use anyhow::{bail, Context, Result};
use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn git_output(cwd: &Path, args: &[&str]) -> Result<String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .output()
        .with_context(|| format!("could not run git {}", args.join(" ")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        bail!(
            "{}",
            if stderr.is_empty() {
                format!("git {} failed with {}", args.join(" "), output.status)
            } else {
                stderr
            }
        );
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

pub fn repository_root(cwd: &Path) -> Result<PathBuf> {
    let common_dir = git_output(
        cwd,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .context("not inside a Git repository")?;
    let common_dir = PathBuf::from(common_dir);

    if common_dir.file_name().is_some_and(|name| name == ".git") {
        return common_dir
            .parent()
            .map(Path::to_path_buf)
            .context("Git common directory has no parent");
    }

    let top_level = git_output(cwd, &["rev-parse", "--show-toplevel"])
        .context("could not determine the Git working directory")?;
    Ok(PathBuf::from(top_level))
}

pub fn local_branches(repo_root: &Path) -> Result<Vec<String>> {
    let output = git_output(
        repo_root,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)",
            "refs/heads/",
        ],
    )?;

    Ok(output
        .lines()
        .map(str::trim)
        .filter(|branch| !branch.is_empty())
        .map(str::to_owned)
        .collect())
}

pub fn current_branch(cwd: &Path) -> Result<String> {
    git_output(cwd, &["branch", "--show-current"])
}

pub fn merge(cwd: &Path, branch: &str) -> Result<()> {
    let status = Command::new("git")
        .args(["merge", "--", branch])
        .current_dir(cwd)
        .status()
        .context("could not run git merge")?;

    if !status.success() {
        bail!("git merge failed; resolve conflicts before removing the worktree");
    }
    Ok(())
}

pub fn delete_branch(repo_root: &Path, branch: &str) -> Result<()> {
    let status = Command::new("git")
        .args(["branch", "-d", "--", branch])
        .current_dir(repo_root)
        .status()
        .with_context(|| format!("could not delete branch '{branch}'"))?;

    if !status.success() {
        bail!("could not delete branch '{branch}'");
    }
    Ok(())
}

pub fn branch_exists(repo_root: &Path, branch: &str) -> Result<bool> {
    let reference = format!("refs/heads/{branch}");
    let output = Command::new("git")
        .args(["show-ref", "--verify", "--quiet", &reference])
        .current_dir(repo_root)
        .status()
        .context("could not check whether the branch exists")?;

    match output.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => bail!("git could not check whether branch '{branch}' exists"),
    }
}

pub fn remove_world_tree(cwd: &Path, tree: &str) -> Result<()> {
    let status = Command::new("dev")
        .args(["tree", "remove"])
        .arg(tree)
        .arg("--yes")
        .current_dir(cwd)
        .status()
        .context("could not run 'dev tree remove'; ensure dev is on PATH")?;

    if !status.success() {
        bail!("dev tree remove failed for '{tree}'");
    }
    Ok(())
}

pub fn is_world_repo(repo_root: &Path) -> bool {
    let Some(home) = env::var_os("HOME").map(PathBuf::from) else {
        return false;
    };
    let world_root = home.join("world");
    let repo_root = repo_root
        .canonicalize()
        .unwrap_or_else(|_| repo_root.to_path_buf());
    let world_root = world_root
        .canonicalize()
        .unwrap_or_else(|_| world_root.to_path_buf());
    repo_root.starts_with(world_root)
}

pub fn cwd_is_inside(cwd: &Path, directory: &Path) -> bool {
    let cwd = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let directory = directory
        .canonicalize()
        .unwrap_or_else(|_| directory.to_path_buf());
    cwd.starts_with(directory)
}
