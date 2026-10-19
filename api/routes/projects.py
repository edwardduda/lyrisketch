from fastapi import APIRouter
from sqlalchemy import func, select

from backend.database.models import Project

from ..deps import DB, get_or_404
from ..schemas import ProjectIn, ProjectOut, ProjectPatch

router = APIRouter(prefix="/projects", tags=["projects"])


@router.get("", response_model=list[ProjectOut])
def list_projects(db: DB):
    return db.scalars(select(Project).order_by(Project.sort, Project.id)).all()


@router.post("", response_model=ProjectOut, status_code=201)
def create_project(body: ProjectIn, db: DB):
    sort = (db.scalar(select(func.max(Project.sort))) or 0) + 1
    project = Project(name=body.name, color=body.color, sort=sort)
    db.add(project)
    db.commit()
    return project


@router.patch("/{project_id}", response_model=ProjectOut)
def update_project(project_id: int, body: ProjectPatch, db: DB):
    project = get_or_404(db, Project, project_id)
    for field, value in body.model_dump(exclude_unset=True).items():
        setattr(project, field, value)
    db.commit()
    return project


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: int, db: DB):
    db.delete(get_or_404(db, Project, project_id))
    db.commit()
