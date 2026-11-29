vim.fn.setenv("MACOSX_DEPLOYMENT_TARGET", "10.15")

local lazypath = vim.fn.stdpath("data") .. "/lazy/lazy.nvim"
if not vim.uv or not vim.uv.fs_stat(lazypath) then
  vim.fn.system({
    "git", "clone", "--filter=blob:none", "https://github.com/folke/lazy.nvim.git",
    "--branch=stable", lazypath,
  })
end
vim.opt.rtp:prepend(lazypath)

require("lazy").setup({
  { "dracula/vim", name = "dracula" },
  "https://tpope.io/vim/commentary",
  {
    "aimdevlee/herdr-nvim-nav",
    config = function()
      -- Herdr owns the Ctrl-b prefix and forwards Ctrl-h/j/k/l here.
      require("herdr-nvim-nav").setup({ with_tmux = false })
    end,
  },
  {
    "nvim-treesitter/nvim-treesitter",
    branch = "master",
    build = ":TSUpdate",
  },
  "nvim-lua/plenary.nvim",
  "nvim-telescope/telescope.nvim",
  {
    "nvim-telescope/telescope-fzf-native.nvim",
    build = "cmake -S. -Bbuild -DCMAKE_BUILD_TYPE=Release && cmake --build build --config Release --target install",
  },
  "lewis6991/gitsigns.nvim",
}, { performance = { rtp = { reset = false } } })

-- lazy.nvim may reset runtimepath during setup; restore the dotfiles runtime
-- before the remaining `derek.*` modules are required.
local runtime = vim.fn.fnamemodify(debug.getinfo(1, "S").source:sub(2), ":p:h:h:h")
vim.opt.runtimepath:prepend(runtime)
vim.opt.runtimepath:append(runtime .. "/after")
