from typing import Annotated

from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session

from backend.database.db import get_session

DB = Annotated[Session, Depends(get_session)]


def get_or_404(session: Session, model, id_: int):
    obj = session.get(model, id_)
    if obj is None:
        raise HTTPException(404, f"{model.__name__} {id_} not found")
    return obj
