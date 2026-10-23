"""Print the hosted database schema for Supabase's SQL editor. Does not connect."""

from pathlib import Path

from sqlalchemy import MetaData
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex, CreateTable

from backend.database import models  # noqa: F401
from backend.database.db import Base


def schema_sql() -> str:
    metadata = MetaData()
    for table in Base.metadata.sorted_tables:
        table.to_metadata(metadata, schema="songcraft")
    statements = [
        "BEGIN;",
        "CREATE SCHEMA IF NOT EXISTS songcraft;",
        "REVOKE ALL ON SCHEMA songcraft FROM PUBLIC;",
    ]
    dialect = postgresql.dialect()
    for table in metadata.sorted_tables:
        statements.append(
            str(CreateTable(table, if_not_exists=True).compile(dialect=dialect)).strip() + ";"
        )
        for index in table.indexes:
            statements.append(
                str(CreateIndex(index, if_not_exists=True).compile(dialect=dialect)) + ";"
            )
        statements.append(f'ALTER TABLE songcraft."{table.name}" ENABLE ROW LEVEL SECURITY;')
    for name in ("supabase_auth.sql", "supabase_rpc.sql", "supabase_critique.sql", "supabase_critique_batch.sql"):
        statements.append((Path(__file__).resolve().parents[1] / "backend/database" / name).read_text())
    statements.append("COMMIT;")
    return "\n".join(line.rstrip() for line in "\n\n".join(statements).splitlines()) + "\n"


if __name__ == "__main__":
    print(schema_sql(), end="")
