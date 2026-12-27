//! The agent panel: the in-app agent's run on the open project, one at a
//! time, in the project's conversation, both of which close with it. Its
//! settings are the preferences' `[agent]`.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicU64, Ordering},
    },
};

use anyhow::Context as _;
use koharu_agent::{Agent, AgentConfig, Confirm, Tools};
use koharu_llm::{Context, Size};
use rig_agent::tool::ToolSet;
use serde::Serialize;
use specta::Type;
use tauri::{State, ipc::Channel};
use tokio_util::task::AbortOnDropHandle;
use tracing::Instrument as _;

use super::{Result, export::Export, import::Import};
use crate::app::App;

/// The agent's runs, numbered in the order they started.
static RUNS: AtomicU64 = AtomicU64::new(0);

/// Confirmations waiting for the panel's answer, by the run's own numbering
/// made unique across runs. A confirmation whose run is cancelled leaves its
/// entry until answered, when sending fails and it goes.
fn confirmations() -> &'static Mutex<HashMap<u64, tokio::sync::oneshot::Sender<bool>>> {
    static WAITING: OnceLock<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<bool>>>> =
        OnceLock::new();
    WAITING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Asks the panel before a call that changes, runs, imports, or exports:
/// registers the answer under the confirmation's id first, so the panel can
/// answer as soon as the agent tells the confirmation event with that id. A
/// run cancelled while waiting drops the receiver, and the entry goes when
/// the panel answers or the next confirmation is registered.
fn confirm() -> Confirm {
    Arc::new(|id, _tool, _arguments| {
        let (answer, waiting) = tokio::sync::oneshot::channel();
        let mut waiting_for = confirmations()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        waiting_for.retain(|_, sender| !sender.is_closed());
        waiting_for.insert(id, answer);
        Box::pin(async move { waiting.await.unwrap_or(false) })
    })
}

/// Answers a confirmation the panel was asked: the call goes on only when
/// `approved`. An id nobody waits on, as a late answer to a cancelled run,
/// does nothing.
#[tauri::command]
#[specta::specta]
pub fn answer_agent_confirmation(id: u64, approved: bool) {
    let answer = confirmations()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .remove(&id);
    if let Some(answer) = answer {
        let _ = answer.send(approved);
    }
}

/// The tools the in-app agent and the MCP server call: the agent's own, and
/// the app's import and export.
pub(crate) fn toolset() -> ToolSet {
    let mut toolset = Tools::toolset();
    toolset.add_tool(Import);
    toolset.add_tool(Export);
    toolset
}

/// What an agent run tells the panel: the agent's events as they come, then
/// how it ended. A cancelled run tells nothing more.
#[derive(Clone, Debug, Serialize, Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    Event { event: koharu_agent::Event },
    Completed { answer: String },
    Failed { error: String },
}

/// Runs `prompt` on the open project, in its conversation, in place of the
/// run going, and answers the run's id at once; `on_event` hears the run's
/// events and how it ended. The model connects inside the run, so closing
/// the project stops a connection as it stops a run.
#[tauri::command]
#[specta::specta]
pub async fn run_agent(
    app: State<'_, Arc<App>>,
    prompt: String,
    on_event: Channel<AgentEvent>,
) -> Result<u64> {
    let config: AgentConfig = koharu_config::get()?;
    let model = config
        .model
        .clone()
        .context("no agent model is set in the preferences")?;
    let span = tracing::info_span!("agent run", sentry.op = "agent.run", model,);
    let id = RUNS.fetch_add(1, Ordering::Relaxed) + 1;
    let mut project = app.project.lock();
    let project = project.as_mut().context("no project is open")?;
    let running = Arc::clone(&app);
    let task = tokio::spawn(
        async move {
            let events = on_event.clone();
            let result = async {
                let conversation = conversation(&running, &model).await?;
                let mut agent = conversation.lock().await;
                agent.set_config(config);
                anyhow::Ok(
                    agent
                        .run(
                            &prompt,
                            move |event| {
                                let _ = events.send(AgentEvent::Event { event });
                            },
                            confirm(),
                        )
                        .await?,
                )
            }
            .await;
            let _ = on_event.send(match result {
                Ok(answer) => AgentEvent::Completed { answer },
                Err(error) => AgentEvent::Failed {
                    error: format!("{error:#}"),
                },
            });
            if let Some(project) = running.project.lock().as_mut()
                && project.run.as_ref().is_some_and(|(going, _)| *going == id)
            {
                // The task is past its last await, so its own abort is moot.
                project.run = None;
            }
        }
        .instrument(span),
    );
    // The run it replaces is aborted as its handle drops.
    project.run = Some((id, AbortOnDropHandle::new(task)));
    Ok(id)
}

#[tauri::command]
#[specta::specta]
pub fn stop_agent(app: State<'_, Arc<App>>, run: u64) {
    if let Some(project) = app.project.lock().as_mut()
        && project.run.as_ref().is_some_and(|(going, _)| *going == run)
    {
        project.run = None;
    }
}

/// Starts the open project's conversation over, as a chat app's new chat
/// does: the run going stops, and the next run begins a new conversation.
#[tauri::command]
#[specta::specta]
pub fn reset_agent(app: State<'_, Arc<App>>) {
    if let Some(project) = app.project.lock().as_mut() {
        project.run = None;
        project.conversation = None;
    }
}

/// The open project's conversation with the agent on `model`, made on its
/// first run.
async fn conversation(app: &App, model: &str) -> anyhow::Result<Arc<tokio::sync::Mutex<Agent>>> {
    let (session, tools) = {
        let project = app.project.lock();
        let project = project.as_ref().context("no project is open")?;
        if let Some((made, conversation)) = &project.conversation
            && made == model
        {
            return Ok(Arc::clone(conversation));
        }
        (Arc::clone(&project.session), app.tools(project))
    };
    let connected = koharu_llm::connect(model, Size::AGENT).await?;
    let conversation = Arc::new(tokio::sync::Mutex::new(Agent::new(
        tools,
        toolset(),
        connected,
        Context::default(),
    )));
    // Kept only while its project is still the open one: one made during a
    // close goes with the run that made it.
    if let Some(project) = app.project.lock().as_mut()
        && Arc::ptr_eq(&project.session, &session)
    {
        project.conversation = Some((model.to_owned(), Arc::clone(&conversation)));
    }
    Ok(conversation)
}
