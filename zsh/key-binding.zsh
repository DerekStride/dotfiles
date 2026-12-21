# Loads the git-fzf file in the functions directory so the _gh functions are loaded
git-fzf

# A helper function to join multi-line output from fzf
join-lines() {
  local item
  while read item; do
    echo -n "${(q)item} "
  done
}

bind-git-helper() {
  local c
  for c in $@; do
    eval "fzf-g$c-widget() { local result=\$(_g$c | join-lines); zle reset-prompt; LBUFFER+=\$result }"
    eval "zle -N fzf-g$c-widget"
    eval "bindkey '^g^$c' fzf-g$c-widget"
  done
}
bind-git-helper f e t r h
unset -f bind-git-helper

_projects() {
  local root="$HOME/src/github.com/derekstride"
  [[ -d $root ]] || return
  find "$root" -mindepth 1 -maxdepth 1 -type d -print | sort |
    fzf-down --prompt="project > " --preview 'ls -la {} | head -40'
}

fzf-project-widget() {
  local result=$(_projects | join-lines)
  zle reset-prompt
  LBUFFER+=$result
}
zle -N fzf-project-widget
bindkey '^g^p' fzf-project-widget

