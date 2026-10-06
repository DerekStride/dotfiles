use crate::cli::{Cli, Command};
use crate::{git, herdr, selection, shell_quote};
use anyhow::{bail, Context, Result};
use std::env;
use std::path::{Path, PathBuf};

pub fn run(cli: Cli) -> Result<()> {
    match cli.command {
        Command::New { branch } => new(branch),
        Command::Switch { branch } => switch(branch),
        Command::Merge { branch } => merge(branch),
        Command::Remove { branches } => remove(branches),
    }
}

fn current_paths() -> Result<(PathBuf, PathBuf)> {
    let cwd = env::current_dir().context("could not determine current directory")?;
    let repo_root = git::repository_root(&cwd)?;
    Ok((cwd, repo_root))
}

fn choose_branch(provided: Option<String>, choices: &[String]) -> Result<Option<String>> {
    match provided {
        Some(branch) => Ok(Some(branch)),
        None => selection::one(choices),
    }
}

fn worktree_branches(worktrees: &[herdr::Worktree]) -> Vec<String> {
    worktrees
        .iter()
        .filter(|worktree| worktree.is_linked_worktree)
        .filter_map(|worktree| worktree.branch.clone())
        .collect()
}

fn find_worktree<'a>(
    worktrees: &'a [herdr::Worktree],
    branch: &str,
) -> Option<&'a herdr::Worktree> {
    worktrees
        .iter()
        .find(|worktree| worktree.is_linked_worktree && worktree.branch.as_deref() == Some(branch))
}

fn find_workspace<'a>(
    workspaces: &'a [herdr::Workspace],
    label: &str,
) -> Option<&'a herdr::Workspace> {
    workspaces.iter().find(|workspace| workspace.label == label)
}

fn new(branch: Option<String>) -> Result<()> {
    let (cwd, repo_root) = current_paths()?;
    let branches = git::local_branches(&repo_root)?;
    if branch.is_none() && branches.is_empty() {
        bail!("no local branches found");
    }
    let Some(branch) = choose_branch(branch, &branches)? else {
        return Ok(());
    };

    let worktrees = herdr::list_worktrees(&repo_root)?;
    if git::is_world_repo(&repo_root) {
        return new_world(&cwd, &repo_root, &branch, &worktrees);
    }

    if let Some(worktree) = find_worktree(&worktrees, &branch) {
        let focus = worktree.open_workspace_id.is_some();
        herdr::open_worktree(&repo_root, &branch, focus)?;
        println!("Opened existing worktree '{branch}' in Herdr.");
        return Ok(());
    }

    let created = herdr::create_worktree(&repo_root, &branch)?;
    if Path::new("/opt/dev/bin/dev").is_file()
        && Path::new(&created.worktree.path).join("dev.yml").is_file()
    {
        herdr::run_in_pane(&created.root_pane.pane_id, "dev up")?;
    }

    println!(
        "Created worktree '{}' at {} in Herdr workspace '{}'.",
        branch, created.worktree.path, created.workspace.workspace_id
    );
    Ok(())
}

fn new_world(
    cwd: &Path,
    repo_root: &Path,
    branch: &str,
    worktrees: &[herdr::Worktree],
) -> Result<()> {
    let workspaces = herdr::list_workspaces()?;
    if let Some(workspace) = find_workspace(&workspaces, branch) {
        herdr::focus_workspace(&workspace.workspace_id)?;
        println!("Focused existing Herdr workspace '{}'.", workspace.label);
        return Ok(());
    }

    if let Some(worktree) = find_worktree(worktrees, branch) {
        herdr::open_worktree(repo_root, branch, worktree.open_workspace_id.is_some())?;
        println!("Opened existing worktree '{branch}' in Herdr.");
        return Ok(());
    }

    let created = herdr::create_workspace(cwd, branch)?;
    let command = format!("dev tree add {} --switch", shell_quote(branch));
    if let Err(error) = herdr::run_in_pane(&created.root_pane.pane_id, &command) {
        let _ = herdr::close_workspace(&created.workspace.workspace_id);
        return Err(error).context("could not start dev tree add in the new Herdr workspace");
    }

    println!(
        "Created Herdr workspace '{}' and started dev tree add for '{}'.",
        created.workspace.workspace_id, branch
    );
    Ok(())
}

fn switch(branch: Option<String>) -> Result<()> {
    let (_cwd, repo_root) = current_paths()?;
    let worktrees = herdr::list_worktrees(&repo_root)?;
    let choices = worktree_branches(&worktrees);
    if branch.is_none() && choices.is_empty() {
        bail!("no Herdr worktrees found");
    }
    let Some(branch) = choose_branch(branch, &choices)? else {
        return Ok(());
    };

    if git::is_world_repo(&repo_root) {
        if let Some(workspace) = find_workspace(&herdr::list_workspaces()?, &branch) {
            herdr::focus_workspace(&workspace.workspace_id)?;
            println!("Focused Herdr workspace '{}'.", workspace.label);
            return Ok(());
        }
    }

    if find_worktree(&worktrees, &branch).is_none() {
        bail!("no Herdr worktree found for branch '{branch}'");
    }

    herdr::open_worktree(&repo_root, &branch, true)?;
    println!("Opened '{branch}' in Herdr.");
    Ok(())
}

fn merge(branch: Option<String>) -> Result<()> {
    let (cwd, repo_root) = current_paths()?;
    let worktrees = herdr::list_worktrees(&repo_root)?;
    let choices = worktree_branches(&worktrees);
    if branch.is_none() && choices.is_empty() {
        bail!("no Herdr worktrees found");
    }
    let Some(branch) = choose_branch(branch, &choices)? else {
        return Ok(());
    };

    let worktree = find_worktree(&worktrees, &branch)
        .with_context(|| format!("no Herdr worktree found for branch '{branch}'"))?;
    if git::current_branch(&cwd)? == branch {
        bail!("cannot merge and remove the current branch '{branch}'");
    }

    git::merge(&cwd, &branch)?;
    remove_one(&cwd, &repo_root, &branch, worktree)?;
    Ok(())
}

fn remove(branches: Vec<String>) -> Result<()> {
    let (cwd, repo_root) = current_paths()?;
    let worktrees = herdr::list_worktrees(&repo_root)?;
    let choices = worktree_branches(&worktrees);
    if branches.is_empty() && choices.is_empty() {
        println!("No Herdr worktrees found.");
        return Ok(());
    }
    let branches = if branches.is_empty() {
        selection::many(&choices)?
    } else {
        branches
    };

    let mut failures = Vec::new();
    for branch in branches {
        let result = find_worktree(&worktrees, &branch)
            .with_context(|| format!("no Herdr worktree found for branch '{branch}'"))
            .and_then(|worktree| remove_one(&cwd, &repo_root, &branch, worktree));

        if let Err(error) = result {
            eprintln!("Could not remove '{branch}': {error:#}");
            failures.push(branch);
        }
    }

    if !failures.is_empty() {
        bail!("failed to remove {} worktree(s)", failures.len());
    }
    Ok(())
}

fn remove_one(
    cwd: &Path,
    repo_root: &Path,
    branch: &str,
    worktree: &herdr::Worktree,
) -> Result<()> {
    let path = Path::new(&worktree.path);
    if git::cwd_is_inside(cwd, path) {
        bail!("run work remove from outside the worktree being removed");
    }

    if git::is_world_repo(repo_root) {
        git::remove_world_tree(cwd, branch)?;
        for workspace in herdr::list_workspaces()? {
            if workspace.label == branch {
                herdr::close_workspace(&workspace.workspace_id)?;
            }
        }
    } else {
        let workspace_id = match &worktree.open_workspace_id {
            Some(workspace_id) => workspace_id.clone(),
            None => {
                herdr::open_worktree(repo_root, branch, false)?
                    .workspace
                    .workspace_id
            }
        };
        herdr::remove_worktree(&workspace_id)?;
    }

    if git::branch_exists(repo_root, branch)? {
        git::delete_branch(repo_root, branch)?;
    }

    println!("Removed worktree and branch '{branch}'.");
    Ok(())
}
