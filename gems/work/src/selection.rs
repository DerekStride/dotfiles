use anyhow::{bail, Context, Result};
use std::io::Write;
use std::process::{Command, Stdio};

pub fn one(options: &[String]) -> Result<Option<String>> {
    select(options, false).map(|mut selected| selected.pop())
}

pub fn many(options: &[String]) -> Result<Vec<String>> {
    select(options, true)
}

fn select(options: &[String], multi: bool) -> Result<Vec<String>> {
    if options.is_empty() {
        return Ok(Vec::new());
    }

    let mut command = Command::new("fzf");
    if multi {
        command.arg("--multi");
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .context("could not run fzf; install fzf or pass a branch name")?;

    if let Some(stdin) = child.stdin.as_mut() {
        stdin
            .write_all(options.join("\n").as_bytes())
            .context("could not pass worktree choices to fzf")?;
        stdin
            .write_all(b"\n")
            .context("could not finish writing worktree choices to fzf")?;
    }

    let output = child
        .wait_with_output()
        .context("could not wait for fzf selection")?;

    if output.status.success() {
        let selected = String::from_utf8_lossy(&output.stdout);
        return Ok(selected
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect());
    }

    match output.status.code() {
        Some(1 | 130) => Ok(Vec::new()),
        _ => bail!("fzf exited with {}", output.status),
    }
}
