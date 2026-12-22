// Excel など、作るのに時間がかかるファイルの保存・共有。
// iPhone では、時間がかかったあとに共有シートを開こうとすると「操作の直後ではない」として止められるため、
// ファイルを作り終えたら「保存・共有する」ボタンを出して、もう一度押してもらう。
import { useState, type ReactNode } from 'react';
import { useStore } from '../store';
import { download } from '../lib/csv';
import { Modal } from './ui';

const isMobile = () => typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent + (navigator.maxTouchPoints > 1 ? ' iPad' : ''));

export function useFileExport(): { exportFile: (name: string, make: () => Promise<Blob>) => Promise<void>; busy: boolean; modal: ReactNode } {
  const { toast } = useStore();
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState<{ name: string; blob: Blob } | null>(null);
  const exportFile = async (name: string, make: () => Promise<Blob>) => {
    if (busy) return;
    setBusy(true);
    try {
      const blob = await make();
      if (isMobile()) setReady({ name, blob });
      else await download(name, blob);
    } catch (e) {
      toast(`ファイルを作れませんでした: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const modal = ready ? (
    <Modal title="ファイルができました" onClose={() => setReady(null)}>
      <div className="stack">
        <div style={{ wordBreak: 'break-all' }}>📄 {ready.name}</div>
        <button
          className="btn primary"
          onClick={async () => {
            try {
              await download(ready.name, ready.blob);
              setReady(null);
            } catch (e) {
              toast(`保存できませんでした: ${e instanceof Error ? e.message : String(e)}`);
            }
          }}
        >
          📤 保存・共有する
        </button>
        <div className="muted" style={{ fontSize: 13 }}>押すと共有の画面が開きます。「ファイルに保存」や LINE を選んでください。</div>
      </div>
    </Modal>
  ) : null;
  return { exportFile, busy, modal };
}
