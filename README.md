# derek does dotfiles

Your dotfiles are how you personalize your system. These are mine.

I was a little tired of having long alias files and everything strewn about
(which is extremely common on other dotfiles projects, too). That led to this
project being much more topic-centric. I realized I could split a lot of things
up into the main areas I used (Ruby, git, system libraries, and so on), so I
structured the project accordingly.

If you're interested in the philosophy behind why projects like these are
awesome, you might want to [read Zach Holman's post on the
subject](http://zachholman.com/2010/08/dotfiles-are-meant-to-be-forked/).

## topical

Everything's built around topic areas. If you're adding a new area to your
forked dotfiles — say, "Java" — you can simply add a `java` directory and put
files in there. Anything with an extension of `.zsh` will get automatically
included into your shell. Anything with an extension of `.symlink` will get
symlinked without extension into `$HOME` when you run `script/bootstrap`.

## what's inside

A lot of stuff. Seriously, a lot of stuff. Check them out in the file browser
above and see what components may mesh up with you.
[Fork it](https://github.com/derekstride/dotfiles/fork), remove what you don't
use, and build on what you do use.

## components

There's a few special files in the hierarchy.

- **bin/**: Anything in `bin/` will get added to your `$PATH` and be made
  available everywhere.
- **Brewfile**: This is a list of applications for [Homebrew Cask](http://caskroom.io) to install: things like ripgrep and fzf and stuff. Might want to edit this file before running any initial setup.
- **topic/\*.zsh**: Any files ending in `.zsh` get loaded into your
  environment.
- **topic/path.zsh**: Any file named `path.zsh` is loaded first and is
  expected to setup `$PATH` or similar.
- **topic/completion.zsh**: Any file named `completion.zsh` is loaded
  last and is expected to setup autocomplete.
- **topic/\*.bash**: Any files ending in `.bash` get loaded into your
  environment after autocompletions are setup.
- **topic/install.sh**: Any file named `install.sh` is executed when you run `script/install`. To avoid being loaded automatically, its extension is `.sh`, not `.zsh`.
- **topic/\*.symlink**: Any file ending in `*.symlink` gets symlinked into
  your `$HOME`. This is so you can keep all of those versioned in your dotfiles
  but still keep those autoloaded files in your home directory. These get
  symlinked in when you run `bin/configure` (run during `script/bootstrap').

## fresh macOS setup

Install Apple's Command Line Tools if prompted, then clone the repo and run these from its directory, in order:

```sh
git clone https://github.com/derekstride/dotfiles.git ~/.dotfiles
cd ~/.dotfiles
script/bootstrap
script/install
script/configure
```

- **`script/bootstrap`** is a one-time first-run step. It installs Homebrew if needed and asks for your Git author name and email to create the local Git config. It does not install packages or link dotfiles.
- **`script/install`** installs or reconciles the packages in `Brewfile` with `brew bundle`, then runs each topic's `install.sh`. Run it after bootstrap and whenever you change the Brewfile or want to rerun setup installers. It does not upgrade all already-installed packages.
- **`script/configure`** uses GNU Stow to link the dotfiles into your home directory. Run it after install (Stow is installed from the Brewfile), and again whenever you add or change stowed configuration. It is safe to rerun.

Everything is configured and tweaked within `~/.dotfiles`. Review the topic configs and edit machine-specific settings before or after linking as appropriate.

## bugs

I want this to work for everyone; that means when you clone it down it should
work for you even though you may not have `rbenv` installed, for example. That
said, I do use this as *my* dotfiles, so there's a good chance I may break
something if I forget to make a check for a dependency.

If you're brand-new to the project and run into any blockers, please
[open an issue](https://github.com/derekstride/dotfiles/issues) on this repository!

## thanks

I forked [Zach Holman's](http://github.com/holman) excellent
[dotfiles](http://github.com/holman/dotfiles) for a couple years before the
weight of my changes and tweaks inspired me to finally roll my own. But Zach's
dotfiles were an easy way to get into bash customization, and then to jump ship
to zsh a bit later. A decent amount of the code in these dotfiles stem or are
inspired from Ryan's original project.
