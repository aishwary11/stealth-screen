use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Notify;

/// Shared stop flag for one in-flight answer. Every clone controls the same request.
#[derive(Clone, Default)]
pub struct CancelToken {
    cancelled: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    /// Resolves once `cancel()` is called. Returns at once when already cancelled.
    pub async fn cancelled(&self) {
        loop {
            // Register before the flag check so a cancel between check and await is not lost.
            let waiter = self.notify.notified();
            tokio::pin!(waiter);
            waiter.as_mut().enable();
            if self.is_cancelled() {
                return;
            }
            waiter.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn cancelled_returns_at_once_when_already_stopped() {
        let token = CancelToken::new();
        token.cancel();
        assert!(token.is_cancelled());
        tokio::time::timeout(Duration::from_millis(100), token.cancelled())
            .await
            .expect("an already cancelled token must resolve immediately");
    }

    #[tokio::test]
    async fn cancelled_wakes_up_when_another_clone_cancels() {
        let token = CancelToken::new();
        let other = token.clone();
        let waiter = tokio::spawn(async move {
            token.cancelled().await;
            token.is_cancelled()
        });
        tokio::task::yield_now().await;
        other.cancel();
        let stopped = tokio::time::timeout(Duration::from_secs(1), waiter)
            .await
            .expect("cancel must wake the waiter")
            .expect("waiter task");
        assert!(stopped);
    }
}
