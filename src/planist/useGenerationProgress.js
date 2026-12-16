import { useEffect, useState } from 'react';
import { apiFetch } from '../api';

export const createGenerationId = () => (
    globalThis.crypto?.randomUUID?.()
    || `generation-${Date.now()}-${Math.random().toString(36).slice(2)}`
);

export function useGenerationProgress(endpoint, generationId, active) {
    const [progressState, setProgressState] = useState(null);

    useEffect(() => {
        if (!active || !generationId) return undefined;

        let cancelled = false;
        let timeoutId;
        const poll = async () => {
            try {
                const response = await apiFetch(`${endpoint}/${encodeURIComponent(generationId)}`);
                if (!response.ok) throw new Error('Nie udało się odczytać postępu generowania.');
                const nextProgress = await response.json();
                if (cancelled) return;
                setProgressState({ generationId, progress: nextProgress });
                if (nextProgress.status !== 'completed' && nextProgress.status !== 'failed') {
                    timeoutId = window.setTimeout(poll, 700);
                }
            } catch (error) {
                if (cancelled) return;
                if (error?.status === 404) {
                    timeoutId = window.setTimeout(poll, 700);
                    return;
                }
                setProgressState({
                    generationId,
                    progress: {
                        stage: 'progress-unavailable',
                        message: error.message || 'Nie można odczytać postępu; generowanie nadal trwa.',
                    },
                });
                timeoutId = window.setTimeout(poll, 1400);
            }
        };

        poll();
        return () => {
            cancelled = true;
            window.clearTimeout(timeoutId);
        };
    }, [active, endpoint, generationId]);

    return progressState?.generationId === generationId ? progressState.progress : null;
}
