import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { run } from "../actions";
import { set, toast, useStore } from "../store";
import { Button, Dialog, Spinner } from "./ui";

export default function CaptureDialog() {
  const busy = useStore((s) => s.busy);
  const [png, setPng] = useState<Uint8Array | null>(null);
  const [url, setUrl] = useState<string | null>(null);

  const grab = () =>
    run("Capturing…", api.capture).then((buf) => {
      if (!buf) return;
      const bytes = new Uint8Array(buf);
      setPng(bytes);
      setUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      });
    });
  useEffect(() => { grab(); }, []);

  const store = async () => {
    if (!png) return;
    const path = await save({ defaultPath: `nanovna-screen-${Date.now()}.png`, filters: [{ name: "PNG", extensions: ["png"] }] });
    if (path && (await run(null, () => api.savePng(path, Array.from(png)).then(() => true)))) toast(`Saved ${path}`, "info");
  };

  return (
    <Dialog title="Device screen" onClose={() => set({ dialog: null })}>
      <div className="capture">
        {url ? <img src={url} alt="NanoVNA LCD screenshot" /> : <div className="capture-ph">{busy ? <span className="btn-busy"><Spinner />Capturing</span> : "No image"}</div>}
        <div className="cal-apply">
          <Button icon="screen" disabled={!!busy} onClick={grab}>{busy === "Capturing…" ? <span className="btn-busy"><Spinner />Capturing</span> : "Refresh"}</Button>
          <Button icon="download" variant="primary" disabled={!png} onClick={store}>Save PNG</Button>
        </div>
      </div>
    </Dialog>
  );
}
