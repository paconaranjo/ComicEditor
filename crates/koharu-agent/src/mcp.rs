//! The agent's tools for outside agents, over MCP's Streamable HTTP on this
//! machine only: rig's tool set, listed and called as MCP tools. Every
//! request must carry the token Options → Servers shows as
//! `Authorization: Bearer <token>`; without it, or with another, the
//! request is refused before any tool is listed or called.

use std::{
    net::{Ipv4Addr, SocketAddr},
    sync::Arc,
};

use axum::{
    extract::{Request, State},
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use parking_lot::RwLock;
use rig_agent::tool::ToolSet;
use rig_core::{
    completion::{
        ToolDefinition,
        message::{DocumentSourceKind, MimeType as _, ToolResultContent},
    },
    tool::{ToolContext, ToolOutput},
};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
        JsonObject, ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig,
        Tool, ToolAnnotations,
    },
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::{Tools, tools::refusal};

/// The MCP server, serving `/mcp` until dropped.
pub struct McpServer {
    address: SocketAddr,
    project: Arc<RwLock<Option<Tools>>>,
    cancel: CancellationToken,
}

impl McpServer {
    /// Serves `toolset`'s tools on 127.0.0.1 at `port`, or a free port for
    /// 0, with no project open. `token` is read on every request, so
    /// regenerating it takes effect at once; an empty token refuses all.
    pub async fn start(
        port: u16,
        toolset: ToolSet,
        token: Arc<RwLock<String>>,
    ) -> anyhow::Result<Self> {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let address = listener.local_addr()?;
        let handler = Handler::new(toolset);
        let project = Arc::clone(&handler.project);
        let cancel = CancellationToken::new();
        // A browser sends an `Origin` and an MCP client doesn't, so refusing
        // every one keeps web pages out, as the MCP spec asks of a local
        // server; rmcp's `Host` check already keeps to loopback.
        let config = StreamableHttpServerConfig::default()
            .enforce_origin_validation()
            .with_cancellation_token(cancel.child_token());
        let service = StreamableHttpService::new(
            move || Ok(handler.clone()),
            Arc::new(LocalSessionManager::default()),
            config,
        );
        let router = axum::Router::new()
            .nest_service("/mcp", service)
            .layer(axum::middleware::from_fn_with_state(token, authorized));
        let stop = cancel.clone();
        tokio::spawn(async move {
            let served = axum::serve(listener, router)
                .with_graceful_shutdown(async move { stop.cancelled().await })
                .await;
            if let Err(error) = served {
                tracing::warn!("the MCP server stopped: {error}");
            }
        });
        Ok(Self {
            address,
            project,
            cancel,
        })
    }

    pub fn address(&self) -> SocketAddr {
        self.address
    }

    /// The project calls go to from now on, or none.
    pub fn open(&self, tools: Option<Tools>) {
        *self.project.write() = tools;
    }
}

impl Drop for McpServer {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

/// Lets a request through only with the current token as its bearer
/// credential. The comparison runs over every byte either way, so how
/// long a refusal takes says nothing about how much of a guess was right.
async fn authorized(
    State(token): State<Arc<RwLock<String>>>,
    request: Request,
    next: Next,
) -> Response {
    let held = token.read().clone();
    let given = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    let accepted = given.is_some_and(|given| {
        !held.is_empty()
            && given.len() == held.len()
            && given
                .bytes()
                .zip(held.bytes())
                .fold(0u8, |diff, (a, b)| diff | (a ^ b))
                == 0
    });
    if accepted {
        next.run(request).await
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

/// Answers one MCP session from rig's tool set, on whichever project is
/// open.
#[derive(Clone)]
struct Handler {
    project: Arc<RwLock<Option<Tools>>>,
    tools: ToolSet,
}

impl Handler {
    fn new(tools: ToolSet) -> Self {
        Self {
            project: Arc::default(),
            tools,
        }
    }

    /// Runs the tool `name` on the open project, its arguments held to its
    /// schema first, as an op the schema leaves out would still parse.
    async fn answer(&self, name: &str, arguments: Value) -> CallToolResult {
        let definitions = self.tools.tool_definitions();
        let tool = definitions.iter().find(|tool| tool.name.as_str() == name);
        if let Some(refusal) = tool.and_then(|tool| refusal(&tool.parameters, &arguments)) {
            return CallToolResult::error(vec![ContentBlock::text(refusal)]);
        }
        let mut context = self
            .project
            .read()
            .as_ref()
            .map_or_else(ToolContext::default, Tools::tool_context);
        let result = self
            .tools
            .execute(name, arguments.to_string(), &mut context)
            .await;
        match result.into_result() {
            Ok(output) => CallToolResult::success(contents(output)),
            Err(error) => CallToolResult::error(contents(error.model_output().clone())),
        }
    }
}

impl ServerHandler for Handler {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("koharu", env!("CARGO_PKG_VERSION")))
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let tools = self.tools.tool_definitions();
        Ok(ListToolsResult::with_all_items(
            tools.iter().map(|tool| listed(tool)).collect(),
        ))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let arguments = Value::Object(request.arguments.unwrap_or_default());
        Ok(self.answer(&request.name, arguments).await.into())
    }
}

/// `tool` as MCP lists it; rig's annotations are MCP's.
fn listed(tool: &ToolDefinition) -> Tool {
    let schema = match &tool.parameters {
        Value::Object(schema) => schema.clone(),
        _ => JsonObject::new(),
    };
    let hints = &tool.annotations;
    Tool::new(
        tool.name.as_str().to_owned(),
        tool.description.clone(),
        schema,
    )
    .annotate(ToolAnnotations::from_raw(
        hints.title.clone(),
        hints.read_only_hint,
        hints.destructive_hint,
        hints.idempotent_hint,
        hints.open_world_hint,
    ))
}

/// A tool's output as MCP content: JSON goes as its text.
fn contents(output: ToolOutput) -> Vec<ContentBlock> {
    let content = |content| match content {
        ToolResultContent::Text(text) => ContentBlock::text(text.text),
        ToolResultContent::Json { value } => ContentBlock::text(value.to_string()),
        ToolResultContent::Image(image) => match image.data {
            DocumentSourceKind::Base64(data) => ContentBlock::image(
                data,
                image
                    .media_type
                    .map_or("image/jpeg", |media| media.to_mime_type()),
            ),
            other => ContentBlock::text(format!("{other:?}")),
        },
    };
    output.into_content().into_iter().map(content).collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn initialize() -> Value {
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "test", "version": "1"},
            },
        })
    }

    async fn post(server: &McpServer, token: Option<&str>, origin: bool) -> reqwest::StatusCode {
        let mut request = reqwest::Client::new()
            .post(format!("http://{}/mcp", server.address()))
            .header("Accept", "application/json, text/event-stream")
            .json(&initialize());
        if let Some(token) = token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        if origin {
            request = request.header("Origin", "http://example.com");
        }
        request.send().await.expect("an answer").status()
    }

    #[tokio::test]
    async fn a_request_without_the_token_is_refused() {
        let token = Arc::new(RwLock::new("secret".to_owned()));
        let server = McpServer::start(0, Tools::toolset(), Arc::clone(&token))
            .await
            .expect("a server");
        assert_eq!(
            post(&server, None, false).await,
            reqwest::StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            post(&server, Some("wrong!"), false).await,
            reqwest::StatusCode::UNAUTHORIZED
        );
        assert_ne!(
            post(&server, Some("secret"), false).await,
            reqwest::StatusCode::UNAUTHORIZED
        );
        // Regenerating takes effect at once: the old token stops working.
        *token.write() = "fresh".to_owned();
        assert_eq!(
            post(&server, Some("secret"), false).await,
            reqwest::StatusCode::UNAUTHORIZED
        );
        assert_ne!(
            post(&server, Some("fresh"), false).await,
            reqwest::StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn a_request_with_an_origin_is_refused() {
        let token = Arc::new(RwLock::new("secret".to_owned()));
        let server = McpServer::start(0, Tools::toolset(), token)
            .await
            .expect("a server");
        assert_eq!(
            post(&server, Some("secret"), true).await,
            reqwest::StatusCode::FORBIDDEN
        );
    }

    fn text(result: &CallToolResult) -> &str {
        let text = result.content.first().and_then(|content| content.as_text());
        text.map_or("", |text| text.text.as_str())
    }

    #[tokio::test]
    async fn a_call_with_no_project_open_fails() {
        let result = Handler::new(Tools::toolset())
            .answer("get_project", json!({}))
            .await;
        assert_eq!(result.is_error, Some(true));
        assert_eq!(text(&result), "no project is open");
    }

    /// An outside agent's call is held to the tool's schema, as the agent's
    /// own is.
    #[tokio::test]
    async fn a_call_that_does_not_fit_its_tool_is_refused() {
        let arguments = json!({"label": "x", "ops": [{"op": "add_file", "bytes": []}]});
        let result = Handler::new(Tools::toolset())
            .answer("edit", arguments)
            .await;
        assert_eq!(result.is_error, Some(true));
        assert!(text(&result).contains("schema"), "{}", text(&result));
    }
}
