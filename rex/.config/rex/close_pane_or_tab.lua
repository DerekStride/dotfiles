rex.action{
  name = "close_pane_or_tab",
  title = "Close Pane, Tab, or Session",
  run = function(ctx, args)
    if not ctx.session_id or not ctx.block_id then
      error("No focused pane or session", 0)
    end

    local view, err = rex.session.view{}
    if not view then error(err, 0) end

    local active_window
    for _, window in ipairs(view.windows or {}) do
      for _, layer in ipairs(window.layers or {}) do
        for _, block in ipairs(layer.blocks or {}) do
          if block.block_id == ctx.block_id then
            active_window = window
            break
          end
        end
        if active_window then break end
      end
      if active_window then break end
    end
    if not active_window then error("Could not find the focused pane's tab", 0) end

    local pane_count = 0
    for _, layer in ipairs(active_window.layers or {}) do
      pane_count = pane_count + #(layer.blocks or {})
    end

    if pane_count > 1 then
      rex.client.queue("pane.close")
    elseif #(view.windows or {}) > 1 then
      local _, close_err = rex.session.close_window{
        window_id = active_window.window_id,
        undoable = true,
      }
      if close_err then error(close_err, 0) end
    else
      local _, destroy_err = rex.session.destroy{
        session_id = ctx.session_id,
        undoable = true,
      }
      if destroy_err then error(destroy_err, 0) end
    end
  end,
}

rex.bind("ctrl+b>x", "close_pane_or_tab")
