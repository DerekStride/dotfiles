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
  { "dracula/vim", name = "dracula", priority = 1000 },
  "https://tpope.io/vim/commentary",
  {
    "nvim-treesitter/nvim-treesitter",
    branch = "master",
    build = ":TSUpdate",
    config = function()
      require("derek.treesitter")
    end,
  },
  "nvim-lua/plenary.nvim",
  {
    "nvim-telescope/telescope.nvim",
    dependencies = {
      "nvim-lua/plenary.nvim",
      {
        "nvim-telescope/telescope-fzf-native.nvim",
        build = "cmake -S. -Bbuild -DCMAKE_BUILD_TYPE=Release && cmake --build build --config Release --target install",
      },
    },
    config = function()
      require("derek.telescope")
    end,
  },
  "lewis6991/gitsigns.nvim",
}, { performance = { rtp = { reset = false } } })

-- lazy.nvim may reset runtimepath during setup; restore the dotfiles runtime
-- before the remaining `derek.*` modules are required.
local plugins_path = debug.getinfo(1, "S").source:sub(2)
local real_plugins = (vim.uv and vim.uv.fs_realpath(plugins_path)) or vim.fn.resolve(plugins_path)
local runtime = vim.fn.fnamemodify(real_plugins, ":p:h:h:h")
vim.opt.runtimepath:prepend(runtime)
vim.opt.runtimepath:append(runtime .. "/after")
