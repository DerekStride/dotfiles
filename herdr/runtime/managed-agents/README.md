# Managed Agents

Hides Agents-view entries whose pane metadata has `managed_by=agent`.
Untagged and human-managed agents stay visible. Lifecycle state, AgentMail,
CLI inventories, notifications, and terminal layouts are unchanged.

`herdr/install.sh` links this local plugin. It reapplies the filter whenever a
Herdr server starts; startup hooks do not run merely when linking the plugin.

```sh
herdr plugin action invoke managed-agents.hide
herdr plugin action invoke managed-agents.show-all
```

Show-all clears only this plugin's view and lasts until hide is invoked or the
server restarts. Herdr supports one active view; applying this filter replaces
another plugin's view.

The orchestration skill tags new delegated peers. Pane tags are not restored
after a server restart, so reapply them when resuming peers. Clear the tag before
reusing a worker pane for a human-managed agent.
