-- renderkitfram D1 Schema v3.0 — artefacts may carry structured metadata: a large film (over the 100 MiB outbound
-- request-body limit of a Worker) is stored in its release as numbered parts and served as one file through the
-- gateway's /files endpoint; the part asset ids live here.
ALTER TABLE artifacts ADD COLUMN meta_json TEXT;
