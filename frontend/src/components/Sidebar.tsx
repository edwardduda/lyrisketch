import { useQueryClient } from '@tanstack/react-query'
import {
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Folder,
  LogOut,
  Music,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { QueryNotice } from './QueryNotice'
import { ScansionLoader } from './ScansionLoader'
import { api } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import { keys, useProjects, useSongs } from '../api/hooks'
import { relativeTime } from '../lib/format'
import { useDelete } from '../lib/useDelete'
import { SONG_DRAG_TYPE, useProjectActions } from '../lib/useProjectActions'
import { useUI } from '../store'

const PALETTE = ['#7cb4f0', '#9d9cf2', '#f08cc0', '#7fd18b', '#f4a868', '#8fd0f2', '#e8d070']

export function Sidebar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { account, signOut } = useAuth()
  const qc = useQueryClient()
  const { projectId, songId, selectProject, openSong, set } = useUI()
  const projectsQuery = useProjects()
  const projects = projectsQuery.data ?? []
  const [projectsOpen, setProjectsOpen] = useState(true)
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [newProject, setNewProject] = useState<string | null>(null)
  const songsQuery = useSongs(projectId, debounced)
  const songs = songsQuery.data ?? []
  const searchPending = query.trim() !== debounced
  const songsEnabled = projectId != null || !!debounced
  const { deleteSong, deleteProject } = useDelete()
  const { renameProject, moveSong } = useProjectActions()
  const [renaming, setRenaming] = useState<number | null>(null)
  const [dropTarget, setDropTarget] = useState<number | null>(null)

  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(query.trim()), 200)
    return () => window.clearTimeout(t)
  }, [query])

  const createProject = async () => {
    const name = newProject?.trim()
    setNewProject(null)
    if (!name) return
    const p = await api.createProject(name, PALETTE[projects.length % PALETTE.length])
    await qc.invalidateQueries({ queryKey: keys.projects })
    selectProject(p.id)
  }

  const createSong = async () => {
    if (projectId == null) return
    const song = await api.createSong(projectId, 'Untitled')
    await qc.invalidateQueries({ queryKey: ['songs'] })
    openSong(song.id, projectId)
  }

  return (
    <aside className="sidebar" id="song-sidebar" aria-label="Projects and songs">
      <div className="sidebar-head">
        <div className="wordmark">LyriSketch</div>
        <button
          className="icon-btn ghost-dark"
          onClick={() => set({ sidebarOpen: false })}
          aria-label="Collapse sidebar"
        >
          <ChevronLeft size={16} />
        </button>
      </div>

      <div className="sidebar-section">
        <div className="sidebar-row-head">
          <button className="sidebar-title" onClick={() => setProjectsOpen(!projectsOpen)}>
            <Folder size={19} strokeWidth={1.6} />
            <span>Projects</span>
            <ChevronUp size={14} className={projectsOpen ? '' : 'flip'} />
          </button>
          <button
            className="icon-btn square-dark"
            onClick={() => setNewProject('')}
            aria-label="New project"
          >
            <Plus size={16} />
          </button>
        </div>
        {projectsOpen && (
          <ul className="project-list" aria-busy={projectsQuery.isPending}>
            {(projectsQuery.isPending || projectsQuery.isError) && <li><QueryNotice query={projectsQuery} label="projects" /></li>}
            {projectsQuery.isSuccess && !projects.length && <li className="empty-note">No projects yet</li>}
            {projects.map((p) => (
              <li
                key={p.id}
                className={`row${dropTarget === p.id ? ' drop-target' : ''}`}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes(SONG_DRAG_TYPE)) return
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  setDropTarget(p.id)
                }}
                onDragLeave={() => setDropTarget((t) => (t === p.id ? null : t))}
                onDrop={(e) => {
                  setDropTarget(null)
                  const songId = Number(e.dataTransfer.getData(SONG_DRAG_TYPE))
                  if (songId) moveSong(songId, p.id)
                }}
              >
                {renaming === p.id ? (
                  <input
                    className="inline-input dark rename"
                    autoFocus
                    aria-label={`Rename project ${p.name}`}
                    defaultValue={p.name}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={(e) => {
                      setRenaming(null)
                      renameProject(p, e.currentTarget.value)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                      if (e.key === 'Escape') {
                        e.currentTarget.value = p.name
                        e.currentTarget.blur()
                      }
                    }}
                  />
                ) : (
                  <>
                    <button
                      className={`project-item${p.id === projectId && !debounced ? ' active' : ''}`}
                      onClick={() => {
                        selectProject(p.id)
                        setQuery('')
                      }}
                      onDoubleClick={() => setRenaming(p.id)}
                      title="Double-click to rename"
                    >
                      <span className="folder-swatch" style={{ background: p.color }} />
                      <span className="row-label">{p.name}</span>
                    </button>
                    <span className="row-tools">
                      <button
                        className="row-icon"
                        onClick={() => setRenaming(p.id)}
                        aria-label={`Rename project ${p.name}`}
                        title="Rename project"
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        className="row-icon danger"
                        onClick={() => deleteProject(p, projects)}
                        aria-label={`Delete project ${p.name}`}
                        title="Delete project"
                      >
                        <Trash2 size={14} />
                      </button>
                    </span>
                  </>
                )}
              </li>
            ))}
            {newProject != null && (
              <li>
                <input
                  className="inline-input dark"
                  autoFocus
                  placeholder="Project name"
                  value={newProject}
                  onChange={(e) => setNewProject(e.target.value)}
                  onBlur={createProject}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') createProject()
                    if (e.key === 'Escape') setNewProject(null)
                  }}
                />
              </li>
            )}
          </ul>
        )}
      </div>

      <div className="sidebar-section works">
        <div className="sidebar-row-head">
          <div className="sidebar-title static">
            <Music size={19} strokeWidth={1.6} />
            <span>Works</span>
          </div>
          <div className="row-actions">
            <button className="icon-btn ghost-dark" onClick={createSong} aria-label="New song">
              <Plus size={16} />
            </button>
            <button
              className="icon-btn ghost-dark"
              onClick={() => {
                setSearching(!searching)
                setQuery('')
              }}
              aria-label="Search songs"
            >
              {searching ? <X size={17} /> : <Search size={17} />}
            </button>
          </div>
        </div>
        {searching && (
          <input
            className="inline-input dark search"
            autoFocus
            placeholder="Search titles and lyrics"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        <ul className="song-list" aria-busy={searchPending || (songsEnabled && songsQuery.isPending)}>
          {searchPending ? <li className="empty-note"><ScansionLoader size="sm" label="Searching songs" /></li> : <>{songsEnabled && <li><QueryNotice query={songsQuery} label="songs" /></li>}
          {songs.map((s) => (
            <li key={s.id} className="row">
              <button
                className={`song-item${s.id === songId ? ' active' : ''}`}
                onClick={() => {
                  openSong(s.id, s.project_id)
                  if (window.matchMedia('(max-width: 820px)').matches) set({ sidebarOpen: false })
                }}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(SONG_DRAG_TYPE, String(s.id))
                  e.dataTransfer.effectAllowed = 'move'
                }}
                title="Drag onto a project to move it"
              >
                <ChevronRight size={12} className="song-chevron" />
                <span className="song-text">
                  <span className="song-title">{s.title}</span>
                  <span className="song-meta">Edited {relativeTime(s.updated_at)}</span>
                </span>
              </button>
              <span className="row-tools">
                <button
                  className="row-icon danger"
                  onClick={() => deleteSong(s)}
                  aria-label={`Delete song ${s.title}`}
                  title="Delete song"
                >
                  <Trash2 size={14} />
                </button>
              </span>
            </li>
          ))}
          {songsEnabled && songsQuery.isSuccess && !songs.length && <li className="empty-note">{debounced ? 'No matches' : 'No songs yet'}</li>}</>}
        </ul>
      </div>

      <div className="sidebar-foot">
        <div className="account-name" title={account.email}>{account.profile ? `${account.profile.first_name} ${account.profile.last_name}` : account.email}</div>
        <button className="foot-btn" onClick={onOpenSettings} aria-label="Settings" title="Settings">
          <Settings size={18} strokeWidth={1.6} aria-hidden="true" />
        </button>
        <button className="foot-btn" onClick={() => void signOut()} aria-label="Log out" title="Log out">
          <LogOut size={18} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </div>
    </aside>
  )
}
