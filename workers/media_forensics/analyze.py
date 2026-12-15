    while True:
        try:
            _raise_if_cancelled(cancel_check)
        except MediaInspectionCancelled:
            _stop_process(process)
            raise

        remaining = timeout_seconds - (time.monotonic() - started)