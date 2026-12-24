// Generated from openrpc.json; do not edit.
export const webPolicy = {
  "document.get": {
    "execution": "asApp",
    "audit": "standard"
  },
  "document.history": {
    "execution": "asUser",
    "audit": "standard"
  },
  "document.put": {
    "execution": "asUser",
    "audit": "critical"
  }
} as const;
