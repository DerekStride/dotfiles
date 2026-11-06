"""Apply the agent-managed peer filter through Herdr's Unix socket API."""

import argparse
import json
import os
import socket
import sys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["hide", "show-all"])
    args = parser.parse_args()

    try:
        source = f"plugin:{os.environ['HERDR_PLUGIN_ID']}"
        params = {"source": source}
        method = "agent.view.clear"
        if args.action == "hide":
            method = "agent.view.set"
            params.update(
                label="My agents",
                filter={
                    "op": "not",
                    "filter": {
                        "op": "eq",
                        "field": {"token": "managed_by"},
                        "value": "agent",
                    },
                },
            )

        request = {"id": f"managed-agents:{args.action}", "method": method, "params": params}
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.settimeout(5)
            connection.connect(os.environ["HERDR_SOCKET_PATH"])
            connection.sendall(json.dumps(request).encode() + b"\n")
            with connection.makefile("rb") as stream:
                response = json.loads(stream.readline(65536))

        if "error" in response:
            raise RuntimeError(json.dumps(response["error"]))
        if response.get("id") != request["id"] or response.get("result", {}).get("type") != "agent_view":
            raise RuntimeError("Unexpected Herdr agent-view response")
    except (KeyError, OSError, ValueError, RuntimeError) as error:
        print(f"managed-agents: {error}", file=sys.stderr)
        return 1

    print(json.dumps(response))
    return 0


if __name__ == "__main__":
    sys.exit(main())
