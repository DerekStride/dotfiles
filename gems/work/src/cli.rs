use clap::{Parser, Subcommand};

#[derive(Debug, Parser)]
#[command(
    name = "work",
    version,
    about = "Git worktree and Herdr workspace manager"
)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Create a worktree and open it in Herdr
    New {
        /// Branch name (opens fzf to choose a local branch if omitted)
        branch: Option<String>,
    },
    /// Open an existing worktree in Herdr
    Switch {
        /// Branch name (opens fzf to choose if omitted)
        branch: Option<String>,
    },
    /// Merge a worktree branch into the current branch, then remove it
    Merge {
        /// Branch name (opens fzf to choose if omitted)
        branch: Option<String>,
    },
    /// Remove worktrees and their branches
    #[command(alias = "rm")]
    Remove {
        /// Branch names (opens fzf to choose worktrees if omitted)
        branches: Vec<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::{Cli, Command};
    use clap::Parser;

    #[test]
    fn remove_accepts_multiple_branches_and_rm_alias() {
        let cli = Cli::try_parse_from(["work", "rm", "first", "second"])
            .expect("remove arguments should parse");
        assert!(matches!(
            cli.command,
            Command::Remove { branches } if branches == ["first", "second"]
        ));
    }

    #[test]
    fn split_is_not_a_command() {
        assert!(Cli::try_parse_from(["work", "split"]).is_err());
    }
}
