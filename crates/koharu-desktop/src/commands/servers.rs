//! Options → Servers' MCP half: whether the local MCP server may run, and
//! the token its clients must carry. Off by default; turning it on makes
//! the token if there is none. The token is stored with the API keys,
//! encrypted, and is only ever shown on that page for copying.

use std::sync::Arc;

use koharu_config::{
    ServersConfig,
    secrets::{ExposeSecret as _, SecretString},
};
use serde::Serialize;
use specta::Type;
use tauri::State;
use uuid::Uuid;

use super::Result;
use crate::app::App;

/// The secret the MCP token is stored under.
const TOKEN: &str = "mcp";

/// What Options → Servers shows for MCP: whether it is on, whether it is
/// listening now, where, and the token to copy, once one exists.
#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct McpInfo {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub token: Option<String>,
}

fn info(app: &App, token: Option<String>) -> McpInfo {
    McpInfo {
        enabled: ServersConfig::mcp_enabled(),
        running: app.mcp_running(),
        port: 7878,
        token,
    }
}

/// The stored token, made and stored first when there is none.
pub async fn token() -> anyhow::Result<String> {
    if let Some(token) = koharu_config::secrets::get(TOKEN).await? {
        return Ok(token.expose_secret().to_owned());
    }
    let token = new_token();
    koharu_config::secrets::set(TOKEN, SecretString::from(token.clone())).await?;
    Ok(token)
}

fn new_token() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

/// The MCP server as Options → Servers shows it. Reading it makes no
/// token: one exists only once the server has been turned on.
#[tauri::command]
#[specta::specta]
pub async fn get_mcp_server(app: State<'_, Arc<App>>) -> Result<McpInfo> {
    let token = koharu_config::secrets::get(TOKEN)
        .await?
        .map(|token| token.expose_secret().to_owned());
    Ok(info(&app, token))
}

/// Turns the MCP server on or off, now and at the next start. Turning it
/// on makes the token first when there is none; a port already taken
/// leaves it enabled but not running, which the page shows.
#[tauri::command]
#[specta::specta]
pub async fn set_mcp_server(app: State<'_, Arc<App>>, enabled: bool) -> Result<McpInfo> {
    if enabled {
        let token = token().await?;
        koharu_config::update(|servers: &mut ServersConfig| servers.mcp_enabled = true)?;
        if let Err(error) = app.start_mcp(token.clone()).await {
            tracing::warn!("couldn't serve MCP on port 7878: {error:#}");
        }
        Ok(info(&app, Some(token)))
    } else {
        koharu_config::update(|servers: &mut ServersConfig| servers.mcp_enabled = false)?;
        app.stop_mcp();
        get_mcp_server(app).await
    }
}

/// Replaces the MCP token: the old one stops working at once, whether or
/// not the server is running.
#[tauri::command]
#[specta::specta]
pub async fn regenerate_mcp_token(app: State<'_, Arc<App>>) -> Result<McpInfo> {
    let token = new_token();
    koharu_config::secrets::set(TOKEN, SecretString::from(token.clone())).await?;
    *app.mcp_token.write() = token.clone();
    Ok(info(&app, Some(token)))
}
