--        __               __        __       _     __
--   ____/ /__  ________  / /_______/ /______(_)___/ /__
--  / __  / _ \/ ___/ _ \/ //_/ ___/ __/ ___/ / __  / _ \  Derek Stride
-- / /_/ /  __/ /  /  __/  < (__  ) /_/ /  / / /_/ /  __/  github.com/derekstride
-- \____/\___/_/   \___/_/|_/____/\__/_/  /_/\____/\___/

local cmd = vim.cmd

vim.g.mapleader = ' '

-- Append the custom runtime path from my dotfiles. Resolve symlinks on the init
-- file so this works whether ~/.config/nvim is a symlinked directory or contains
-- a symlinked init.lua, and when ZSH is not set (for example, in headless installs).
local init_path = debug.getinfo(1, 'S').source:sub(2)
local real_init = (vim.uv and vim.uv.fs_realpath(init_path)) or vim.fn.resolve(init_path)
local nvim_dir = vim.fn.fnamemodify(real_init, ':p:h:h:h')
vim.opt.runtimepath:prepend(nvim_dir .. '/runtime')
vim.opt.runtimepath:append(nvim_dir .. '/runtime/after')

require('derek')

local function apply_colorscheme(appearance)
  local colorscheme = appearance == 'light' and 'alucard' or 'dracula'
  if vim.g.colors_name ~= colorscheme then
    cmd('silent! colorscheme ' .. colorscheme)
  end
end

local function parse_color_component(value)
  if not value or #value == 0 or #value > 4 then
    return nil
  end

  local color = tonumber(value, 16)
  local max = tonumber(string.rep('f', #value), 16)
  return color and color / max or nil
end

local function update_colorscheme_from_terminal(response)
  local r, g, b = response:match('^\027%]11;rgb:(%x+)/(%x+)/(%x+)$')
  if not r then
    r, g, b = response:match('^\027%]11;rgba:(%x+)/(%x+)/(%x+)/%x+$')
  end
  if not r or #r > 4 or #g > 4 or #b > 4 then
    return
  end

  local red = parse_color_component(r)
  local green = parse_color_component(g)
  local blue = parse_color_component(b)
  if not red or not green or not blue then
    return
  end

  local luminance = 0.299 * red + 0.587 * green + 0.114 * blue
  vim.schedule(function()
    apply_colorscheme(luminance >= 0.5 and 'light' or 'dark')
  end)
end

vim.api.nvim_create_autocmd('TermResponse', {
  group = vim.api.nvim_create_augroup('DerekColorscheme', { clear = true }),
  callback = function(event)
    update_colorscheme_from_terminal(event.data.sequence)
  end,
})

vim.api.nvim_create_user_command('RefreshColorscheme', function()
  io.stdout:write('\027]11;?\007')
  io.stdout:flush()
end, {})

apply_colorscheme('dark')
vim.api.nvim_create_autocmd('VimEnter', {
  group = 'DerekColorscheme',
  once = true,
  callback = function()
    io.stdout:write('\027]11;?\007')
    io.stdout:flush()
  end,
})
