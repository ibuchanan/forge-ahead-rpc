// Generated from openrpc.json; do not edit.
export const webPolicy = {
  "document.get": {
    "callPath": [
      "web"
    ],
    "execution": "asApp",
    "audit": "standard"
  },
  "document.history": {
    "callPath": [
      "web"
    ],
    "execution": "asUser",
    "audit": "standard"
  },
  "document.put": {
    "callPath": [
      "web"
    ],
    "execution": "asUser",
    "audit": "critical"
  }
} as const;
