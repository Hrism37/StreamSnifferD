import { useEffect, useState } from 'react';
import type { AppSettings } from '../shared/settings';
import type { KeySummary, MediaCandidate, TaskView } from '../shared/types';

export function useCandidates(): { candidates: MediaCandidate[]; loading: boolean } {
  const [candidates, setCandidates] = useState<MediaCandidate[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const unsubscribe = window.streamsniffer.sniff.onCandidates((list) => {
      if (!alive) return;
      setCandidates(list);
      setLoading(false);
    });
    void window.streamsniffer.sniff
      .listCandidates()
      .then((list) => {
        if (!alive) return;
        setCandidates(list);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return { candidates, loading };
}

export function useTasks(): { tasks: TaskView[]; loading: boolean } {
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const unsubscribe = window.streamsniffer.tasks.onTasks((list) => {
      if (!alive) return;
      setTasks(list);
      setLoading(false);
    });
    void window.streamsniffer.tasks
      .list()
      .then((list) => {
        if (!alive) return;
        setTasks(list);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return { tasks, loading };
}

export function useKeys(): { keys: KeySummary[]; loading: boolean } {
  const [keys, setKeys] = useState<KeySummary[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const unsubscribe = window.streamsniffer.keys.onKeys((list) => {
      if (!alive) return;
      setKeys(list);
      setLoading(false);
    });
    void window.streamsniffer.keys
      .list()
      .then((list) => {
        if (!alive) return;
        setKeys(list);
        setLoading(false);
      })
      .catch(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return { keys, loading };
}

export function useAppSettings(): {
  settings: AppSettings | null;
  setSettings: (next: AppSettings) => void;
} {
  const [settings, setSettings] = useState<AppSettings | null>(null);

  useEffect(() => {
    let alive = true;
    const unsubscribe = window.streamsniffer.settings.onChanged((next) => {
      if (alive) setSettings(next);
    });
    void window.streamsniffer.settings
      .get()
      .then((next) => {
        if (alive) setSettings(next);
      })
      .catch(() => {
        // 初始读取失败时保持空状态
      });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return { settings, setSettings };
}
