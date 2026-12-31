"""Domain errors mapped to HTTP responses in main.py."""
from __future__ import annotations


class SonoraError(Exception):
    status_code = 400
    code = "sonora_error"

    def __init__(self, message: str, *, code: str | None = None, status_code: int | None = None, extra: dict | None = None):
        super().__init__(message)
        self.message = message
        self.extra = extra or {}
        if code:
            self.code = code
        if status_code:
            self.status_code = status_code


class BadRequest(SonoraError):
    status_code = 400
    code = "bad_request"


class NotFound(SonoraError):
    status_code = 404
    code = "not_found"


class ModelUnavailable(SonoraError):
    status_code = 409
    code = "model_unavailable"


class PipelineFailure(SonoraError):
    status_code = 400
    code = "pipeline_failed"


class JobConflict(SonoraError):
    """The requested state change is not allowed for the job's current state (409)."""

    status_code = 409
    code = "job_conflict"


class DuplicateJob(JobConflict):
    """An identical job is already queued or running (409)."""

    code = "job_duplicate"

    def __init__(self, job_id: str):
        super().__init__(
            f"An identical job is already active (job {job_id}). Wait for it to finish, cancel it, or resubmit with dedupe disabled.",
            extra={"job_id": job_id},
        )


class ResourceInUse(SonoraError):
    """The resource is still referenced by other records, an active job, or a file that cannot be removed (409)."""

    status_code = 409
    code = "resource_in_use"


class JobCancelled(Exception):
    """Internal control-flow signal raised inside a job handler when cancellation is requested.

    Never raised for synchronous API calls (they do not pass a cancellation callback) and never
    mapped to an HTTP response: the worker catches it and finalises the job as cancelled.
    """
