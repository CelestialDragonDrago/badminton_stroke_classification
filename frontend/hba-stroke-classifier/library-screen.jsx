import { useState, useMemo, useEffect, useRef } from 'react';
import { useTheme, Btn, Badge, SectionHeader } from './shared';
import matchesData from './data/matches.json';

const frameModules = import.meta.glob('./data/frames/*.jpg', { eager: true, import: 'default' });
const frameUrl = (id) => frameModules[`./data/frames/${id}.jpg`];

function toVideo(m) {
  return {
    id: m.id,
    source: 'library',
    match: m.title,
    tournament: [m.tournament, m.year, m.round].filter(Boolean).join(' '),
    duration: '—',
    strokes: m.strokes,
    annotated: true,
    youtubeId: m.youtubeId,
    url: m.url,
    fps: m.fps,
    sets: m.sets,
    year: m.year,
    round: m.round,
    strokeTimes: m.strokeTimes || [],
  };
}

const CURATED = matchesData.filter(m => m.curated).map(toVideo);
const ALL = matchesData.map(toVideo);

/* ─── Upload persistence (Gap 3: IndexedDB for blob bytes) ──────────
 *
 * Two layers:
 *   1. localStorage `bsc.uploads`  — small, JSON-serialisable metadata
 *      array. Survives refresh.
 *   2. IndexedDB `bsc / uploads`   — actual File / Blob bytes keyed by
 *      upload id. Survives refresh too, modulo the browser pruning
 *      storage under quota pressure.
 *   3. Module-level SESSION_FILES  — in-memory {file, objectURL} cache
 *      for the current page session, populated either by a fresh
 *      upload or by rehydrating from IndexedDB. Wiped on refresh; we
 *      repopulate it on module load via rehydrateSessionFromIDB().
 */
const UPLOADS_KEY = 'bsc.uploads';
const SESSION_FILES = new Map(); // id -> { file: File, objectURL: string }

const IDB_DB_NAME = 'bsc';
const IDB_STORE   = 'uploads';
let _idbPromise = null;
function idbOpen() {
  if (_idbPromise) return _idbPromise;
  _idbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(IDB_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
  return _idbPromise;
}
async function idbPut(id, blob) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put({ id, blob });
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
    tx.onabort    = () => reject(tx.error || new Error('IDB tx aborted'));
  });
}
async function idbGet(id) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(id);
    req.onsuccess = () => resolve(req.result?.blob ?? null);
    req.onerror   = () => reject(req.error);
  });
}
async function idbDelete(id) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror    = () => reject(tx.error);
  });
}

async function rehydrateSessionFromIDB() {
  if (typeof indexedDB === 'undefined') return;
  const entries = listStoredUploads();
  let restored = 0;
  for (const e of entries) {
    if (SESSION_FILES.has(e.id)) continue;
    try {
      const blob = await idbGet(e.id);
      if (!blob) continue;
      const file = new File([blob], e.filename || 'upload.mp4', { type: blob.type || 'video/mp4' });
      SESSION_FILES.set(e.id, { file, objectURL: URL.createObjectURL(file) });
      restored++;
    } catch { /* noop */ }
  }
  if (restored > 0) {
    window.dispatchEvent(new CustomEvent('bsc.uploads.changed'));
  }
}

// Kick off rehydration the moment the module loads so the first render
// of the My Uploads list mostly shows green status dots. The fetch is
// async; useStoredUploads listens for the 'bsc.uploads.changed' event
// dispatched once rehydration finishes.
if (typeof window !== 'undefined') {
  Promise.resolve().then(() => rehydrateSessionFromIDB().catch(() => { /* noop */ }));
}

function listStoredUploads() {
  try { return JSON.parse(localStorage.getItem(UPLOADS_KEY) || '[]'); }
  catch { return []; }
}
function saveStoredUploads(arr) {
  localStorage.setItem(UPLOADS_KEY, JSON.stringify(arr));
  window.dispatchEvent(new CustomEvent('bsc.uploads.changed'));
}
function recordUpload(file) {
  const id = `upload_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const entry = {
    id, filename: file.name, size: file.size,
    uploaded_at: new Date().toISOString(),
  };
  const arr = listStoredUploads();
  arr.unshift(entry);
  saveStoredUploads(arr);
  bindFileToUpload(id, file);
  // Persist the blob to IDB so it survives refresh. Best-effort: any
  // failure (quota, private mode) is logged but doesn't break the upload.
  idbPut(id, file).catch(err => console.warn('[bsc] IDB put failed for', id, err));
  return entry;
}
function bindFileToUpload(id, file) {
  const prev = SESSION_FILES.get(id);
  if (prev?.objectURL) URL.revokeObjectURL(prev.objectURL);
  SESSION_FILES.set(id, { file, objectURL: URL.createObjectURL(file) });
  idbPut(id, file).catch(err => console.warn('[bsc] IDB rebind failed for', id, err));
}
function deleteUpload(id) {
  const arr = listStoredUploads().filter(e => e.id !== id);
  saveStoredUploads(arr);
  const s = SESSION_FILES.get(id);
  if (s?.objectURL) URL.revokeObjectURL(s.objectURL);
  SESSION_FILES.delete(id);
  idbDelete(id).catch(err => console.warn('[bsc] IDB delete failed for', id, err));
}
export function getSessionFile(id) { return SESSION_FILES.get(id) ?? null; }
function toUploadVideo(entry) {
  const s = SESSION_FILES.get(entry.id);
  return {
    id: entry.id,
    source: 'upload',
    match: entry.filename,
    tournament: `Your upload — ${new Date(entry.uploaded_at).toLocaleDateString('en-AU')}`,
    duration: '—',
    strokes: 0,
    annotated: false,
    file: s?.file ?? null,
    objectURL: s?.objectURL ?? null,
    filename: entry.filename,
    size: entry.size,
    uploadedAt: entry.uploaded_at,
    strokeTimes: [],
  };
}
function fmtSize(bytes) {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[u]}`;
}
function useStoredUploads() {
  const [items, setItems] = useState(() => listStoredUploads());
  useEffect(() => {
    const refresh = () => setItems(listStoredUploads());
    window.addEventListener('bsc.uploads.changed', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('bsc.uploads.changed', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return items;
}

function VideoCard({ video, selected, onSelect }) {
  const { t } = useTheme();
  const [hov, setHov] = useState(false);
  const src = frameUrl(video.youtubeId);
  return (
    <div
      onClick={() => onSelect(video)}
      onMouseEnter={() => setHov(true)}
      onMouseLeave={() => setHov(false)}
      style={{
        background: selected ? t.blueDim : hov ? t.surface2 : t.surface,
        border: `1.5px solid ${selected ? t.blue : hov ? t.blue + '55' : t.border}`,
        borderRadius: 10, padding: 14, cursor: 'pointer',
        transition: 'all 0.15s',
        display: 'flex', flexDirection: 'column', gap: 10,
      }}
    >
      <div style={{
        height: 110, borderRadius: 7, overflow: 'hidden',
        position: 'relative', background: '#000',
      }}>
        {src && (
          <img
            src={src}
            alt=""
            loading="lazy"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        )}
        {selected && (
          <div style={{
            position: 'absolute', top: 6, right: 6,
            width: 22, height: 22, borderRadius: '50%',
            background: '#22C55E', display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: '#fff', fontSize: 12, fontWeight: 700,
          }}>✓</div>
        )}
      </div>
      <div>
        <div style={{ fontSize: 13, fontWeight: 600, color: t.text, marginBottom: 2, lineHeight: 1.35, textWrap: 'pretty' }}>
          {video.match}
        </div>
        <div style={{ fontSize: 11, color: t.muted }}>{video.tournament}</div>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <Badge color="green">Annotated</Badge>
        <Badge color="blue">{video.strokes} strokes</Badge>
      </div>
    </div>
  );
}

function BrowseAllModal({ onSelect, onClose }) {
  const { t } = useTheme();
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return ALL;
    return ALL.filter(v =>
      v.match.toLowerCase().includes(q) ||
      v.tournament.toLowerCase().includes(q)
    );
  }, [query]);

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.65)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 100, padding: 32,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: t.surface, border: `1px solid ${t.border}`,
          borderRadius: 12, width: 'min(640px, 100%)', maxHeight: '80vh',
          display: 'flex', flexDirection: 'column',
          boxShadow: '0 24px 60px rgba(0,0,0,0.55)',
        }}
      >
        <div style={{
          padding: '18px 20px', borderBottom: `1px solid ${t.border}`,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14,
        }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600, color: t.text }}>Browse Videos</div>
            <div style={{ fontSize: 11, color: t.muted, marginTop: 2 }}>
              Match library + your uploaded files
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'none', border: 'none', color: t.muted,
              fontSize: 22, cursor: 'pointer', padding: 4, lineHeight: 1,
            }}
            aria-label="Close"
          >×</button>
        </div>

        <div style={{ overflowY: 'auto' }}>
          <div style={{
            padding: '14px 20px 6px',
            fontSize: 11, color: t.muted,
            textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600,
          }}>
            My Uploads
          </div>
          <MyUploadsList onSelect={onSelect} />

          <div style={{
            padding: '14px 20px 6px',
            fontSize: 11, color: t.muted,
            textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600,
            borderTop: `1px solid ${t.border}`,
            marginTop: 6,
          }}>
            Match Library — {filtered.length} of {ALL.length}
          </div>

          <div style={{ padding: '10px 20px 12px' }}>
            <input
              autoFocus
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search by player or tournament…"
              style={{
                width: '100%', padding: '10px 12px',
                background: t.surface2, border: `1px solid ${t.border}`,
                borderRadius: 7, color: t.text, fontSize: 13,
                fontFamily: "'Space Grotesk', sans-serif", outline: 'none',
                boxSizing: 'border-box',
              }}
            />
          </div>

          <div style={{ paddingBottom: 12 }}>
            {filtered.length === 0 && (
              <div style={{ padding: '20px 20px', textAlign: 'center', color: t.muted, fontSize: 13 }}>
                No matches found.
              </div>
            )}
            {filtered.map(v => (
              <button
                key={v.id}
                onClick={() => onSelect(v)}
                style={{
                  width: '100%', padding: '10px 20px',
                  background: 'none', border: 'none', cursor: 'pointer',
                  display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 14,
                  textAlign: 'left', color: t.text,
                  fontFamily: "'Space Grotesk', sans-serif",
                }}
                onMouseEnter={e => e.currentTarget.style.background = t.surface2}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: t.text, marginBottom: 2 }}>
                    {v.match}
                  </div>
                  <div style={{ fontSize: 11, color: t.muted }}>{v.tournament}</div>
                </div>
                <div style={{
                  fontSize: 11, color: t.muted, whiteSpace: 'nowrap',
                  fontFamily: "'JetBrains Mono', monospace",
                }}>
                  {v.strokes} strokes
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

const UPLOAD_STAGES = [
  { id: 'upload',  label: 'Uploading video',        ms: 1600 },
  { id: 'meta',    label: 'Extracting metadata',    ms: 900  },
  { id: 'frames',  label: 'Decoding key frames',    ms: 1200 },
  { id: 'ready',   label: 'Preparing for markup',   ms: 600  },
];

function UploadingPanel({ filename, onDone }) {
  const { t } = useTheme();
  const [stage, setStage] = useState(0);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (stage >= UPLOAD_STAGES.length) {
      const id = setTimeout(onDone, 200);
      return () => clearTimeout(id);
    }
    setProgress(0);
    const start = Date.now();
    const dur = UPLOAD_STAGES[stage].ms;
    const tick = setInterval(() => {
      const f = Math.min(1, (Date.now() - start) / dur);
      setProgress(f);
      if (f >= 1) {
        clearInterval(tick);
        setStage(s => s + 1);
      }
    }, 50);
    return () => clearInterval(tick);
  }, [stage, onDone]);

  return (
    <div style={{
      background: t.surface, border: `1px solid ${t.border}`, borderRadius: 10,
      padding: '24px 28px',
    }}>
      <div style={{
        display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 18,
      }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: t.text }}>{filename}</div>
        <div style={{ fontSize: 12, color: t.muted, fontFamily: "'JetBrains Mono', monospace" }}>
          {Math.min(stage, UPLOAD_STAGES.length - 1) + 1} / {UPLOAD_STAGES.length}
        </div>
      </div>

      {UPLOAD_STAGES.map((s, i) => {
        const done = i < stage;
        const active = i === stage;
        const pct = active ? progress : done ? 1 : 0;
        return (
          <div key={s.id} style={{ marginBottom: 12 }}>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 10, marginBottom: 5,
              fontSize: 12, color: done ? t.success : active ? t.text : t.muted,
            }}>
              <span style={{
                display: 'inline-flex', width: 16, height: 16, borderRadius: '50%',
                alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                background: done ? t.success : active ? t.blue : 'transparent',
                border: `1.5px solid ${done ? t.success : active ? t.blue : t.border}`,
                color: '#fff', fontSize: 9, fontWeight: 700,
              }}>
                {done ? '✓' : active ? '' : ''}
              </span>
              <span style={{ flex: 1, fontWeight: active ? 600 : 400 }}>{s.label}</span>
              <span style={{
                fontSize: 11, fontFamily: "'JetBrains Mono', monospace",
                color: t.muted, opacity: done || active ? 1 : 0.5,
              }}>
                {Math.round(pct * 100)}%
              </span>
            </div>
            <div style={{ height: 3, background: t.surface2, borderRadius: 2, overflow: 'hidden' }}>
              <div style={{
                height: '100%', width: `${pct * 100}%`,
                background: done ? t.success : t.blue,
                transition: active ? 'width 0.05s linear' : 'width 0.2s ease',
              }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function UploadTab({ onUpload }) {
  const { t } = useTheme();
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(null);
  const fileInputRef = useRef(null);
  const stored = useStoredUploads();

  const acceptFile = (file) => {
    if (!file) return;
    setDragOver(false);
    setUploading({ filename: file.name, file });
  };

  if (uploading) {
    return (
      <UploadingPanel
        filename={uploading.filename}
        onDone={() => {
          const entry = recordUpload(uploading.file);
          onUpload(toUploadVideo(entry));
        }}
      />
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/x-msvideo,video/*"
        style={{ display: 'none' }}
        onChange={e => {
          const file = e.target.files?.[0];
          // Reset so re-picking the same file later still fires onChange.
          e.target.value = '';
          acceptFile(file);
        }}
      />
      <div
        onDragOver={e => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={e => { e.preventDefault(); acceptFile(e.dataTransfer.files?.[0]); }}
        onClick={() => fileInputRef.current?.click()}
        style={{
          border: `2px dashed ${dragOver ? t.blue : t.border}`,
          borderRadius: 12, padding: '52px 32px', textAlign: 'center',
          background: dragOver ? t.blueDim : t.surface2,
          transition: 'all 0.2s', cursor: 'pointer',
        }}
      >
        <div style={{ fontSize: 32, marginBottom: 12, opacity: 0.7 }}>⬆</div>
        <div style={{ fontSize: 15, fontWeight: 600, color: t.text, marginBottom: 6 }}>
          Drop video here, or click to browse
        </div>
        <div style={{ fontSize: 12, color: t.muted }}>MP4, MOV, AVI · up to 10 GB</div>
      </div>

      <div style={{ display: 'flex', gap: 12, padding: '14px 16px', background: t.surface2, borderRadius: 8, border: `1px solid ${t.border}` }}>
        <div style={{ fontSize: 20 }}>ℹ</div>
        <div style={{ fontSize: 12, color: t.muted, lineHeight: 1.6 }}>
          Your upload stays on this device — the file is sent to the
          backend only when you click <em>Submit for Analysis</em> on the
          Configure screen. Past uploads appear under <em>My Uploads</em>
          in the <em>Browse all matches</em> dialog; if you've refreshed,
          re-pick the file to continue using it.
        </div>
      </div>

      {stored.length > 0 && (
        <div style={{
          background: t.surface, border: `1px solid ${t.border}`,
          borderRadius: 8, padding: '14px 16px',
        }}>
          <div style={{ fontSize: 11, color: t.muted, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600 }}>
            {stored.length} past upload{stored.length === 1 ? '' : 's'} on this device
          </div>
          <div style={{ fontSize: 12, color: t.muted, lineHeight: 1.6 }}>
            Open the <strong style={{ color: t.text }}>Match Library</strong> tab → <strong style={{ color: t.text }}>Browse all</strong> to pick one of your earlier uploads.
          </div>
        </div>
      )}
    </div>
  );
}

/* ─── My Uploads section (used inside BrowseAllModal) ───────────── */
function MyUploadsList({ onSelect }) {
  const { t } = useTheme();
  const items = useStoredUploads();
  const rebindInputRef = useRef(null);
  const pendingIdRef = useRef(null);

  if (items.length === 0) {
    return (
      <div style={{ padding: '14px 20px', fontSize: 12, color: t.muted }}>
        No uploads yet. Drop a video on the <em>Upload Video</em> tab to add one.
      </div>
    );
  }

  const handleRebind = (id) => {
    pendingIdRef.current = id;
    rebindInputRef.current?.click();
  };

  const onRebindFileChosen = (e) => {
    const file = e.target.files?.[0];
    const id = pendingIdRef.current;
    e.target.value = ''; // reset so the same file can be picked twice
    pendingIdRef.current = null;
    if (!file || !id) return;
    bindFileToUpload(id, file);
    const entry = listStoredUploads().find(x => x.id === id);
    if (entry) onSelect(toUploadVideo(entry));
  };

  return (
    <div>
      <input
        ref={rebindInputRef}
        type="file"
        accept="video/mp4,video/quicktime,video/x-msvideo,video/*"
        style={{ display: 'none' }}
        onChange={onRebindFileChosen}
      />
      {items.map(entry => {
        const live = !!getSessionFile(entry.id);
        return (
          <div
            key={entry.id}
            style={{
              padding: '10px 20px',
              display: 'flex', alignItems: 'center', gap: 14,
              borderBottom: `1px solid ${t.border}`,
            }}
          >
            <div style={{
              width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
              background: live ? t.success : t.muted,
              boxShadow: live ? `0 0 0 3px ${t.success}22` : 'none',
            }} title={live ? 'Ready to use' : 'Re-upload required'} />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: t.text, marginBottom: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {entry.filename}
              </div>
              <div style={{ fontSize: 11, color: t.muted, fontFamily: "'JetBrains Mono', monospace" }}>
                {fmtSize(entry.size)} · {new Date(entry.uploaded_at).toLocaleString('en-AU')}
                {!live && <span style={{ color: t.warning, marginLeft: 8 }}>— file not in session</span>}
              </div>
            </div>
            <button
              onClick={() => live ? onSelect(toUploadVideo(entry)) : handleRebind(entry.id)}
              style={{
                background: live ? t.blue : t.surface2,
                color: live ? '#fff' : t.text,
                border: `1px solid ${live ? t.blue : t.border}`,
                borderRadius: 5, padding: '5px 12px', fontSize: 12, fontWeight: 600,
                cursor: 'pointer', fontFamily: "'Space Grotesk', sans-serif",
              }}
            >
              {live ? 'Use' : 'Re-upload'}
            </button>
            <button
              onClick={() => {
                if (confirm(`Delete "${entry.filename}" from your uploads list?`)) deleteUpload(entry.id);
              }}
              style={{
                background: 'none', border: 'none',
                color: t.muted, fontSize: 16, cursor: 'pointer',
                padding: '2px 6px', lineHeight: 1,
              }}
              aria-label="Delete upload"
              title="Delete from list"
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function LibraryScreen({ onNext }) {
  const { t } = useTheme();
  const [tab, setTab] = useState('library');
  const [selected, setSelected] = useState(null);
  const [browsing, setBrowsing] = useState(false);

  // Defensive: also kick off a rehydrate from IndexedDB when the screen
  // mounts, in case the module-level kick-off raced ahead of the React
  // tree being live. No-op when SESSION_FILES is already populated.
  useEffect(() => {
    rehydrateSessionFromIDB().catch(() => { /* noop */ });
  }, []);

  return (
    <div style={{ maxWidth: 1080, margin: '0 auto', padding: 32 }}>
      <SectionHeader
        title="Select Match Video"
        subtitle={`Showing ${CURATED.length} recent matches — browse all to see the full library, or upload your own footage.`}
      />

      <div style={{ display: 'flex', borderBottom: `1px solid ${t.border}`, marginBottom: 24 }}>
        {[['library', 'Match Library'], ['upload', 'Upload Video']].map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            style={{
              padding: '10px 20px', background: 'none', border: 'none', marginBottom: -1,
              borderBottom: tab === id ? `2px solid ${t.blue}` : '2px solid transparent',
              color: tab === id ? t.blue : t.muted,
              fontSize: 14, fontWeight: tab === id ? 600 : 400,
              cursor: 'pointer', fontFamily: "'Space Grotesk', sans-serif",
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'library' ? (
        <>
          <div style={{
            fontSize: 11, color: t.muted, marginBottom: 10,
            textTransform: 'uppercase', letterSpacing: '0.06em', fontWeight: 600,
          }}>
            Recent matches
          </div>
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
            gap: 14, marginBottom: 16,
          }}>
            {CURATED.map(v => (
              <VideoCard
                key={v.id}
                video={v}
                selected={selected?.id === v.id}
                onSelect={setSelected}
              />
            ))}
          </div>

          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 24 }}>
            <button
              onClick={() => setBrowsing(true)}
              style={{
                background: 'none', border: `1px solid ${t.border}`,
                color: t.muted, padding: '10px 18px', borderRadius: 7,
                fontSize: 13, cursor: 'pointer',
                fontFamily: "'Space Grotesk', sans-serif",
                transition: 'all 0.15s',
              }}
              onMouseEnter={e => { e.currentTarget.style.color = t.text; e.currentTarget.style.borderColor = t.blue; }}
              onMouseLeave={e => { e.currentTarget.style.color = t.muted; e.currentTarget.style.borderColor = t.border; }}
            >
              Browse all {ALL.length} matches →
            </button>
          </div>

          {selected && (
            <div style={{
              position: 'sticky', bottom: 24,
              background: t.surface, border: `1px solid ${t.border}`,
              borderRadius: 10, padding: '14px 20px',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              boxShadow: '0 8px 32px rgba(0,0,0,0.35)',
            }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: t.text }}>{selected.match}</div>
                <div style={{ fontSize: 12, color: t.muted }}>
                  {selected.tournament} · {selected.strokes} annotated strokes
                </div>
              </div>
              <Btn onClick={() => onNext(selected)}>Begin Markup →</Btn>
            </div>
          )}

          {browsing && (
            <BrowseAllModal
              onSelect={v => { setSelected(v); setBrowsing(false); }}
              onClose={() => setBrowsing(false)}
            />
          )}
        </>
      ) : (
        <UploadTab onUpload={v => onNext(v)} />
      )}
    </div>
  );
}
