"""ASGI entry point for Cloudflare Python Workers."""

from workers import asgi

from api.cloudflare import create_worker_app

Default = asgi.entrypoint(create_worker_app())
