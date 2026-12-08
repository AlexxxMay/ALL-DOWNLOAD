//! Запуск и отслеживание загрузок: потоки чтения вывода yt-dlp,
//! события прогресса («download-update»), отмена процесса.

use crate::progress::{self, LineEvent};
use crate::ytdlp;
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, ExitStatus};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSnap {
    pub id: u64,
    pub url: String,
    pub title: String,
    pub dir: String,
    pub quality_label: String,
    pub audio_track_label: String,
    pub status: String,
    pub status_text: String,
    pub percent: f64,
    pub speed: Option<String>,
    pub eta: Option<String>,
    pub total: Option<String>,
    pub file: Option<String>,
    pub error: Option<String>,
    pub warning: Option<String>,
    pub started_at: u64,
}

pub struct Job {
    pub snap: JobSnap,
    pub child: Option<Child>,
    pub canceled: bool,
    pub stderr_tail: Vec<String>,
    pub last_emit: Instant,
}

#[derive(Default)]
pub struct Downloads {
    inner: Arc<Mutex<Inner>>,
    next_id: AtomicU64,
}

#[derive(Default)]
struct Inner {
    jobs: HashMap<u64, Job>,
}

pub struct StartParams {
    pub url: String,
    pub title: String,
    pub dir: String,
    pub format_spec: String,
    pub merge_ext: Option<String>,
    pub extract: Option<String>,
    pub quality_label: String,
    pub audio_track_label: String,
    pub warning: Option<String>,
    pub resource_dir: Option<PathBuf>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn emit_snap(app: &AppHandle, snap: &JobSnap) {
    let _ = app.emit("download-update", snap);
}

impl Downloads {
    pub fn list(&self) -> Vec<JobSnap> {
        let inner = self.inner.lock().unwrap();
        let mut v: Vec<JobSnap> = inner.jobs.values().map(|j| j.snap.clone()).collect();
        v.sort_by_key(|s| std::cmp::Reverse(s.id));
        v
    }

    pub fn start(&self, app: AppHandle, p: StartParams) -> JobSnap {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let mut job = Job {
            snap: JobSnap {
                id,
                url: p.url.clone(),
                title: p.title.clone(),
                dir: p.dir.clone(),
                quality_label: p.quality_label,
                audio_track_label: p.audio_track_label,
                status: "starting".into(),
                status_text: "Подготовка…".into(),
                percent: 0.0,
                speed: None,
                eta: None,
                total: None,
                file: None,
                error: None,
                warning: p.warning,
                started_at: now_ms(),
            },
            child: None,
            canceled: false,
            stderr_tail: Vec::new(),
            last_emit: Instant::now(),
        };

        let resource_dir = p.resource_dir.clone();
        let bins = ytdlp::resolve(resource_dir.as_deref());
        let spawn_res: Result<Child, String> = match bins.yt_dlp {
            Some(ref yt) => {
                let args = ytdlp::build_download_args(
                    &job.snap.url,
                    &job.snap.dir,
                    &p.format_spec,
                    p.merge_ext.as_deref(),
                    p.extract.as_deref(),
                );
                ytdlp::spawn_download(
                    yt,
                    &args,
                    PathBuf::from(&job.snap.dir).as_path(),
                    resource_dir.as_deref(),
                )
            }
            None => Err(ytdlp::YT_DLP_MISSING.to_string()),
        };

        match spawn_res {
            Ok(mut child) => {
                let stdout = child.stdout.take();
                let stderr = child.stderr.take();
                job.child = Some(child);
                let snap0 = job.snap.clone();
                self.inner.lock().unwrap().jobs.insert(id, job);
                emit_snap(&app, &snap0);

                if let Some(so) = stdout {
                    let inner = Arc::clone(&self.inner);
                    let app2 = app.clone();
                    thread::spawn(move || {
                        for line in BufReader::new(so).lines().map_while(Result::ok) {
                            on_line(&app2, &inner, id, &line);
                        }
                    });
                }
                if let Some(se) = stderr {
                    let inner = Arc::clone(&self.inner);
                    thread::spawn(move || {
                        for line in BufReader::new(se).lines().map_while(Result::ok) {
                            let mut g = inner.lock().unwrap();
                            if let Some(job) = g.jobs.get_mut(&id) {
                                job.stderr_tail.push(line);
                                if job.stderr_tail.len() > 10 {
                                    job.stderr_tail.remove(0);
                                }
                            }
                        }
                    });
                }
                let inner = Arc::clone(&self.inner);
                let app3 = app.clone();
                thread::spawn(move || waiter(&app3, &inner, id));
            }
            Err(e) => {
                job.snap.status = "error".into();
                job.snap.status_text = "Ошибка".into();
                job.snap.error = Some(e);
                let snap0 = job.snap.clone();
                self.inner.lock().unwrap().jobs.insert(id, job);
                emit_snap(&app, &snap0);
            }
        }

        self.inner
            .lock()
            .unwrap()
            .jobs
            .get(&id)
            .map(|j| j.snap.clone())
            .expect("задача должна быть вставлена")
    }

    /// Отмена активной задачи (группа процессов гасится целиком).
    pub fn cancel(&self, id: u64) -> bool {
        let mut g = self.inner.lock().unwrap();
        if let Some(job) = g.jobs.get_mut(&id) {
            let active = matches!(
                job.snap.status.as_str(),
                "starting" | "downloading" | "processing"
            );
            if active {
                if let Some(child) = job.child.as_mut() {
                    job.canceled = true;
                    ytdlp::kill_tree(child);
                    return true;
                }
            }
        }
        false
    }
}

fn on_line(app: &AppHandle, inner: &Arc<Mutex<Inner>>, id: u64, line: &str) {
    let Some(event) = progress::parse_line(line) else {
        return;
    };
    let mut g = inner.lock().unwrap();
    let Some(job) = g.jobs.get_mut(&id) else {
        return;
    };
    let active = matches!(
        job.snap.status.as_str(),
        "starting" | "downloading" | "processing"
    );
    let mut emit_now = false;
    let mut throttled = false;
    match event {
        LineEvent::Destination { file } => {
            job.snap.file = Some(file);
            emit_now = true;
        }
        LineEvent::Final { file } => {
            job.snap.file = Some(file);
            emit_now = true;
        }
        LineEvent::Progress {
            percent,
            total,
            speed,
            eta,
        } => {
            if active {
                if job.snap.status == "starting" {
                    job.snap.status = "downloading".into();
                    job.snap.status_text = "Скачивание…".into();
                }
                if job.snap.status == "downloading" {
                    job.snap.percent = percent;
                    job.snap.total = Some(total);
                    job.snap.speed = speed;
                    job.snap.eta = eta;
                    if job.last_emit.elapsed() >= Duration::from_millis(200) {
                        job.last_emit = Instant::now();
                        throttled = true;
                    }
                }
            }
        }
        LineEvent::Processing { stage } => {
            if active {
                let text = progress::stage_text(&stage);
                if job.snap.status != "processing" || job.snap.status_text != text {
                    job.snap.status = "processing".into();
                    job.snap.status_text = text;
                    job.snap.speed = None;
                    job.snap.eta = None;
                    emit_now = true;
                }
            }
        }
    }
    let snap = if emit_now || throttled {
        Some(job.snap.clone())
    } else {
        None
    };
    drop(g);
    if let Some(s) = snap {
        emit_snap(app, &s);
    }
}

fn waiter(app: &AppHandle, inner: &Arc<Mutex<Inner>>, id: u64) {
    loop {
        let res: Result<Option<ExitStatus>, String> = {
            let mut g = inner.lock().unwrap();
            match g.jobs.get_mut(&id) {
                None => return,
                Some(job) => match job.child.as_mut() {
                    None => return,
                    Some(child) => match child.try_wait() {
                        Ok(s) => Ok(s),
                        Err(e) => Err(format!("Ошибка ожидания процесса: {}", e)),
                    },
                },
            }
        };
        match res {
            Err(e) => {
                let mut g = inner.lock().unwrap();
                if let Some(job) = g.jobs.get_mut(&id) {
                    job.snap.status = "error".into();
                    job.snap.status_text = "Ошибка".into();
                    job.snap.error = Some(e);
                    let snap = job.snap.clone();
                    drop(g);
                    emit_snap(app, &snap);
                }
                return;
            }
            Ok(None) => thread::sleep(Duration::from_millis(100)),
            Ok(Some(status)) => {
                finalize(app, inner, id, status);
                return;
            }
        }
    }
}

fn finalize(app: &AppHandle, inner: &Arc<Mutex<Inner>>, id: u64, status: ExitStatus) {
    let mut g = inner.lock().unwrap();
    let Some(job) = g.jobs.get_mut(&id) else {
        return;
    };
    if job.canceled {
        job.snap.status = "canceled".into();
        job.snap.status_text = "Отменено".into();
        job.snap.error = None;
    } else if status.success() {
        job.snap.status = "done".into();
        job.snap.status_text = "Готово".into();
        job.snap.percent = 100.0;
        job.snap.speed = None;
        job.snap.eta = None;
        job.snap.error = None;
    } else {
        let code = status.code();
        let tail = job.stderr_tail.join("\n");
        let mut msg = ytdlp::friendly_error(&tail);
        if let Some(c) = code {
            msg = format!("{} (код {})", msg, c);
        }
        job.snap.status = "error".into();
        job.snap.status_text = "Ошибка".into();
        job.snap.error = Some(msg);
    }
    let snap = job.snap.clone();
    drop(g);
    emit_snap(app, &snap);
}
