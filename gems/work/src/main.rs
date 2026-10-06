mod cli;
mod commands;
mod git;
mod herdr;
mod selection;

use clap::Parser;

fn main() {
    if let Err(error) = commands::run(cli::Cli::parse()) {
        eprintln!("Error: {error:#}");
        std::process::exit(1);
    }
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(test)]
mod tests {
    use super::shell_quote;

    #[test]
    fn shell_quote_escapes_single_quotes() {
        assert_eq!(shell_quote("it's safe"), "'it'\\''s safe'");
    }
}
