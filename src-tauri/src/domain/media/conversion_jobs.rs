// Backend-managed batch conversion types and execution helpers.
// This module owns per-item conversion transactions so cancel/failure cleanup
// does not leak into the modal or queue layers.
use super::{ffmpeg::FfmpegTools, images, videos};
use crate::domain::filesystem as fs;
use serde::{Deserialize, Serialize};
mod output;
use fs::transfer::recovery::OverwriteJournal;
use output::ConversionOutput;
use std::collections::HashMap;
use std::path::Path;

mod batch;
#[cfg(test)]
mod batch_tests;

use crate::domain::filesystem::transfer::TRANSFER_CANCELLED_MESSAGE;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ConversionJobItem {
    Image {
        #[serde(rename = "sourcePath")]
        source_path: String,
        #[serde(rename = "destinationPath")]
        destination_path: String,
        #[serde(rename = "deleteSourceAfterSuccess")]
        delete_source_after_success: bool,
        options: images::ImageConvertOptions,
    },
    Video {
        #[serde(rename = "sourcePath")]
        source_path: String,
        #[serde(rename = "destinationPath")]
        destination_path: String,
        #[serde(rename = "deleteSourceAfterSuccess")]
        delete_source_after_success: bool,
        options: videos::VideoConvertOptions,
    },
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversionReport {
    pub converted: usize,
    pub failed: usize,
    pub failures: Vec<String>,
    pub failed_sources: Vec<String>,
    pub warnings: Vec<String>,
    #[serde(skip)]
    pub(crate) destination: fs::transfer::destination::DestinationSummary,
}

pub(crate) type ConversionProgressCallback = dyn FnMut(fs::TransferProgressUpdate);
type BatchTools = HashMap<String, Result<FfmpegTools, String>>;

enum ConversionExecutionError {
    Cancelled,
    Aborted(String),
    Failed(String),
}

impl ConversionJobItem {
    pub fn source_path(&self) -> &str {
        match self {
            Self::Image { source_path, .. } | Self::Video { source_path, .. } => source_path,
        }
    }

    pub(crate) fn destination_path(&self) -> &str {
        match self {
            Self::Image {
                destination_path, ..
            }
            | Self::Video {
                destination_path, ..
            } => destination_path,
        }
    }

    fn delete_source_after_success(&self) -> bool {
        match self {
            Self::Image {
                delete_source_after_success,
                ..
            }
            | Self::Video {
                delete_source_after_success,
                ..
            } => *delete_source_after_success,
        }
    }

    fn overwrite(&self) -> bool {
        match self {
            Self::Image { options, .. } => options.overwrite.unwrap_or(false),
            Self::Video { options, .. } => options.overwrite.unwrap_or(false),
        }
    }
}

pub(crate) fn convert_items(
    journal: &OverwriteJournal,
    items: Vec<ConversionJobItem>,
    mut on_progress: Option<&mut ConversionProgressCallback>,
    mut on_control: Option<&mut fs::TransferControlCallback>,
) -> Result<ConversionReport, String> {
    if items.is_empty() {
        return Err("No conversion items were provided.".to_string());
    }
    batch::validate_paths(&items)?;

    let total_items = items.len();
    let mut report = ConversionReport {
        converted: 0,
        failed: 0,
        failures: Vec::new(),
        failed_sources: Vec::new(),
        warnings: Vec::new(),
        destination: Default::default(),
    };

    // A batch may contain several configured installations. Check each once,
    // including failed checks. A subsequent job starts with fresh discovery.
    let mut tools = BatchTools::new();
    for item in items {
        if let Some(control) = on_control.as_mut() {
            control()?;
        }

        let processed_before = report.converted + report.failed;
        emit_progress(
            &mut on_progress,
            fs::TransferProgressUpdate {
                processed: processed_before,
                total: total_items,
                current_path: Some(item.source_path().to_string()),
                progress_percent: batch_progress_percent(processed_before, total_items),
                status_text: Some(format!("Starting {}", item_label(item.source_path()))),
                ..Default::default()
            },
        );

        let result = convert_single_item(
            journal,
            &item,
            &mut tools,
            processed_before,
            total_items,
            &mut on_progress,
            &mut on_control,
        );

        match result {
            Ok(warning) => {
                if let Some(warning) = warning {
                    report.warnings.push(warning);
                }
                report.converted += 1;
                report
                    .destination
                    .record_output(Path::new(item.destination_path()));
                let processed = report.converted + report.failed;
                emit_progress(
                    &mut on_progress,
                    fs::TransferProgressUpdate {
                        processed,
                        total: total_items,
                        current_path: Some(item.destination_path().to_string()),
                        progress_percent: batch_progress_percent(processed, total_items),
                        ..Default::default()
                    },
                );
            }
            Err(error) => match error {
                ConversionExecutionError::Cancelled => {
                    return Err(TRANSFER_CANCELLED_MESSAGE.to_string());
                }
                ConversionExecutionError::Aborted(error) => {
                    return Err(error);
                }
                ConversionExecutionError::Failed(error) => {
                    report.failed += 1;
                    report.failed_sources.push(item.source_path().to_owned());
                    report
                        .failures
                        .push(format!("{}: {error}", item.source_path()));
                    let processed = report.converted + report.failed;
                    emit_progress(
                        &mut on_progress,
                        fs::TransferProgressUpdate {
                            processed,
                            total: total_items,
                            current_path: Some(item.source_path().to_string()),
                            progress_percent: batch_progress_percent(processed, total_items),
                            status_text: Some("Failed".to_string()),
                            ..Default::default()
                        },
                    );
                }
            },
        }
    }

    Ok(report)
}

fn convert_single_item(
    journal: &OverwriteJournal,
    item: &ConversionJobItem,
    tools: &mut BatchTools,
    processed_before: usize,
    total_items: usize,
    on_progress: &mut Option<&mut ConversionProgressCallback>,
    on_control: &mut Option<&mut fs::TransferControlCallback>,
) -> Result<Option<String>, ConversionExecutionError> {
    let output = ConversionOutput::prepare(item).map_err(ConversionExecutionError::Failed)?;
    let result = run_encoder(
        item,
        tools,
        &output,
        processed_before,
        total_items,
        on_progress,
        on_control,
    )
    .and_then(|()| {
        if let Some(control) = on_control.as_mut() {
            control()?;
        }
        Ok(())
    });
    if let Err(error) = result {
        return match output.discard() {
            Ok(()) if error == TRANSFER_CANCELLED_MESSAGE => {
                Err(ConversionExecutionError::Cancelled)
            }
            Ok(()) => Err(ConversionExecutionError::Failed(error)),
            Err(cleanup) => Err(ConversionExecutionError::Aborted(format!(
                "{error}. {cleanup}"
            ))),
        };
    }
    output
        .commit(journal)
        .map_err(ConversionExecutionError::Failed)
}

fn run_encoder(
    item: &ConversionJobItem,
    tools: &mut BatchTools,
    output: &ConversionOutput,
    processed_before: usize,
    total_items: usize,
    on_progress: &mut Option<&mut ConversionProgressCallback>,
    on_control: &mut Option<&mut fs::TransferControlCallback>,
) -> Result<(), String> {
    match item.clone() {
        ConversionJobItem::Image { options, .. } => images::convert_image(
            &output.source,
            &output.payload,
            &options,
            item.delete_source_after_success() || item.overwrite(),
        ),
        ConversionJobItem::Video { mut options, .. } => {
            options.overwrite = Some(false);
            options.progress = Some(videos::VideoConvertProgressOptions {
                completed_items: processed_before,
                total_items,
            });
            let mut video_progress = |update: videos::VideoProgressUpdate| {
                emit_progress(
                    on_progress,
                    fs::TransferProgressUpdate {
                        processed: update.processed,
                        total: update.total,
                        current_path: update.current_path,
                        progress_percent: update.progress_percent,
                        status_text: update.status_text,
                        rate_text: update.rate_text,
                        ..Default::default()
                    },
                );
            };
            let control_callback = on_control.as_mut().map(|callback| &mut **callback);
            let configured = options.ffmpeg_path.as_deref().unwrap_or_default().trim();
            let installation = tools
                .entry(configured.to_owned())
                .or_insert_with(|| FfmpegTools::resolve(Some(configured)))
                .as_ref()
                .map_err(String::clone)?;
            videos::convert_video(
                output.source.to_string_lossy().into_owned(),
                output.payload.to_string_lossy().into_owned(),
                options,
                installation,
                Some(&mut video_progress),
                control_callback,
            )
        }
    }
}

fn emit_progress(
    callback: &mut Option<&mut ConversionProgressCallback>,
    update: fs::TransferProgressUpdate,
) {
    let Some(handler) = callback.as_mut() else {
        return;
    };
    handler(update);
}

fn batch_progress_percent(processed: usize, total: usize) -> Option<f64> {
    if total == 0 {
        return None;
    }
    Some(((processed as f64) / (total as f64) * 100.0).clamp(0.0, 100.0))
}

fn item_label(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(path)
        .to_string()
}
