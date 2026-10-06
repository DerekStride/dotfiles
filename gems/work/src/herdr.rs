use anyhow::{bail, Context, Result};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::Value;
use std::ffi::OsString;
use std::path::Path;
use std::process::{Command, Output};

#[derive(Debug, Clone, Deserialize)]
pub struct Worktree {
    pub path: String,
    pub branch: Option<String>,
    pub is_linked_worktree: bool,
    pub open_workspace_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Workspace {
    pub workspace_id: String,
    pub label: String,
}

#[derive(Debug, Deserialize)]
pub struct CreatedWorktree {
    pub worktree: Worktree,
    pub workspace: Workspace,
    pub root_pane: Pane,
}

#[derive(Debug, Deserialize)]
pub struct OpenedWorktree {
    pub workspace: Workspace,
}

#[derive(Debug, Deserialize)]
pub struct CreatedWorkspace {
    pub workspace: Workspace,
    pub root_pane: Pane,
}

#[derive(Debug, Deserialize)]
pub struct Pane {
    pub pane_id: String,
}

#[derive(Debug, Deserialize)]
struct WorktreeListResult {
    worktrees: Vec<Worktree>,
}

#[derive(Debug, Deserialize)]
struct WorkspaceListResult {
    workspaces: Vec<Workspace>,
}

fn execute(args: Vec<OsString>) -> Result<Output> {
    let display = args
        .iter()
        .map(|arg| arg.to_string_lossy())
        .collect::<Vec<_>>()
        .join(" ");
    let output = Command::new("herdr")
        .args(&args)
        .output()
        .context("could not run Herdr; ensure herdr is installed and on PATH")?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        if detail.is_empty() {
            bail!("herdr {display} failed with {}", output.status);
        }
        bail!("herdr {display} failed: {detail}");
    }

    Ok(output)
}

fn request(args: Vec<OsString>) -> Result<Value> {
    let display = args
        .iter()
        .map(|arg| arg.to_string_lossy())
        .collect::<Vec<_>>()
        .join(" ");
    let output = execute(args)?;
    serde_json::from_slice(&output.stdout)
        .with_context(|| format!("herdr {display} returned invalid JSON"))
}

fn string_args(args: &[&str]) -> Vec<OsString> {
    args.iter().map(OsString::from).collect()
}

fn result<T: DeserializeOwned>(response: Value, expected_type: &str) -> Result<T> {
    let result = response
        .get("result")
        .context("Herdr API response is missing result")?;
    let actual_type = result
        .get("type")
        .and_then(Value::as_str)
        .context("Herdr API response is missing result type")?;

    if actual_type != expected_type {
        bail!("expected Herdr result '{expected_type}', got '{actual_type}'");
    }

    serde_json::from_value(result.clone()).context("invalid Herdr API result")
}

pub fn list_worktrees(repo_root: &Path) -> Result<Vec<Worktree>> {
    let mut args = string_args(&["worktree", "list", "--cwd"]);
    args.push(repo_root.as_os_str().to_os_string());
    let response = request(args)?;
    Ok(result::<WorktreeListResult>(response, "worktree_list")?.worktrees)
}

pub fn create_worktree(repo_root: &Path, branch: &str) -> Result<CreatedWorktree> {
    let mut args = string_args(&["worktree", "create", "--cwd"]);
    args.push(repo_root.as_os_str().to_os_string());
    args.extend(string_args(&["--branch", branch, "--no-focus"]));
    let response = request(args)?;
    result(response, "worktree_created")
}

pub fn open_worktree(repo_root: &Path, branch: &str, focus: bool) -> Result<OpenedWorktree> {
    let mut args = string_args(&["worktree", "open", "--cwd"]);
    args.push(repo_root.as_os_str().to_os_string());
    args.extend(string_args(&["--branch", branch]));
    args.push(OsString::from(if focus { "--focus" } else { "--no-focus" }));
    let response = request(args)?;
    result(response, "worktree_opened")
}

pub fn remove_worktree(workspace_id: &str) -> Result<()> {
    let mut args = string_args(&["worktree", "remove", "--workspace"]);
    args.push(OsString::from(workspace_id));
    let response = request(args)?;
    let _: Value = result(response, "worktree_removed")?;
    Ok(())
}

pub fn list_workspaces() -> Result<Vec<Workspace>> {
    let response = request(string_args(&["workspace", "list"]))?;
    Ok(result::<WorkspaceListResult>(response, "workspace_list")?.workspaces)
}

pub fn create_workspace(cwd: &Path, label: &str) -> Result<CreatedWorkspace> {
    let mut args = string_args(&["workspace", "create", "--cwd"]);
    args.push(cwd.as_os_str().to_os_string());
    args.extend(string_args(&["--label", label, "--no-focus"]));
    let response = request(args)?;
    result(response, "workspace_created")
}

pub fn focus_workspace(workspace_id: &str) -> Result<()> {
    let mut args = string_args(&["workspace", "focus"]);
    args.push(OsString::from(workspace_id));
    let _ = request(args)?;
    Ok(())
}

pub fn close_workspace(workspace_id: &str) -> Result<()> {
    let mut args = string_args(&["workspace", "close"]);
    args.push(OsString::from(workspace_id));
    let _ = request(args)?;
    Ok(())
}

pub fn run_in_pane(pane_id: &str, command: &str) -> Result<()> {
    execute(vec![
        OsString::from("pane"),
        OsString::from("run"),
        OsString::from(pane_id),
        OsString::from(command),
    ])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{result, WorktreeListResult};
    use serde_json::json;

    #[test]
    fn decodes_worktree_list_response() {
        let response = json!({
            "id": "cli:worktree:list",
            "result": {
                "type": "worktree_list",
                "source": {},
                "worktrees": [{
                    "path": "/worktrees/feature",
                    "branch": "feature",
                    "is_bare": false,
                    "is_detached": false,
                    "is_prunable": false,
                    "is_linked_worktree": true,
                    "open_workspace_id": "w2",
                    "label": "feature"
                }]
            }
        });
        let listed = result::<WorktreeListResult>(response, "worktree_list")
            .expect("Herdr worktree response should decode");
        assert_eq!(listed.worktrees[0].branch.as_deref(), Some("feature"));
        assert_eq!(listed.worktrees[0].open_workspace_id.as_deref(), Some("w2"));
    }

    #[test]
    fn rejects_unexpected_response_type() {
        let response = json!({"result": {"type": "workspace_list"}});
        assert!(result::<WorktreeListResult>(response, "worktree_list").is_err());
    }
}
