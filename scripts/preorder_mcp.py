#!/usr/bin/env python3
"""MCP stdio entry point for Vavia group preorder campaign tools.

Equivalent to `preorder.py mcp`. Configure in the server
environment: VAVIA_PREORDER_CONTRACT_ID plus role key files
VAVIA_PREORDER_SELLER_KEY_FILE, VAVIA_PREORDER_BUYER_KEY_FILE and
VAVIA_PREORDER_ARBITER_KEY_FILE. Secrets are never tool arguments.
"""
import preorder

if __name__ == "__main__":
    preorder.run_mcp()
