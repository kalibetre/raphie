import type { Attachment } from "@raphie/contracts";
import { Download, ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { BackendWorkspace } from "../../../infrastructure/http/backend-workspace";
import { Button } from "../../../shared/ui/button";
import { Dialog, DialogContent, DialogTitle } from "../../../shared/ui/dialog";
import { AttachmentCard, fileSize, isShownImage } from "./attachment-card";

/**
 * The files the bot sent with its reply: images in the reply itself, sized
 * to the column and opened full size on a click; anything else as a card to
 * download.
 */
export function ReplyFiles({
  files,
  workspace,
  onError,
}: {
  files: Attachment[];
  workspace: BackendWorkspace;
  onError: () => void;
}) {
  const images = files.filter(isShownImage);
  const others = files.filter((file) => !isShownImage(file));
  return (
    <div className="reply-files">
      {images.map((file) => (
        <ReplyImage
          key={file.id}
          file={file}
          workspace={workspace}
          onError={onError}
        />
      ))}
      {others.length > 0 && (
        <ul className="message-attachments" aria-label="Files from the bot">
          {others.map((file) => (
            <li key={file.id}>
              <AttachmentCard
                file={file}
                workspace={workspace}
                onError={onError}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Saves an archived file under its own name. */
async function save(workspace: BackendWorkspace, file: Attachment) {
  const blob = await workspace.download(`/api/files/${file.id}`);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One image, fetched once it is near the screen. */
function ReplyImage({
  file,
  workspace,
  onError,
}: {
  file: Attachment;
  workspace: BackendWorkspace;
  onError: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [image, setImage] = useState<{ id: string; url: string }>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let url: string | undefined;
    void workspace
      .download(`/api/files/${file.id}`)
      .then((blob) => {
        if (!active) return;
        url = URL.createObjectURL(new Blob([blob], { type: file.mimeType }));
        setImage({ id: file.id, url });
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [workspace, file.id, file.mimeType, visible]);

  async function download() {
    setSaving(true);
    try {
      await save(workspace, file);
    } catch {
      onError();
    } finally {
      setSaving(false);
    }
  }

  const url = image?.id === file.id ? image.url : undefined;
  return (
    <figure className="reply-image">
      <div className="reply-image-frame" ref={frame} data-loaded={!!url}>
        {url ? (
          <button
            type="button"
            className="reply-image-open"
            aria-label={`Open ${file.name} full size`}
            onClick={() => setOpen(true)}
          >
            <img src={url} alt={file.name} onError={() => setFailed(true)} />
          </button>
        ) : failed ? (
          <span className="reply-image-missing">
            <ImageOff size={18} aria-hidden="true" />
            Could not load the image
          </span>
        ) : (
          <span className="reply-image-loading" aria-label="Loading image" />
        )}
      </div>
      <figcaption className="reply-image-caption">
        <span className="reply-image-name" title={file.name}>
          {file.name}
        </span>
        <span className="reply-image-size">{fileSize(file.size)}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Download ${file.name}`}
          title="Download"
          disabled={saving}
          onClick={() => void download()}
        >
          <Download size={15} aria-hidden="true" />
        </Button>
      </figcaption>
      {url && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="reply-image-dialog sm:max-w-[min(1100px,calc(100vw-2rem))]">
            <DialogTitle className="reply-image-dialog-title">
              {file.name}
            </DialogTitle>
            <div className="reply-image-full">
              <img src={url} alt={file.name} />
            </div>
            <div className="reply-image-dialog-actions">
              <span className="reply-image-size">{fileSize(file.size)}</span>
              <Button
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={() => void download()}
              >
                <Download size={14} aria-hidden="true" />
                Download
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </figure>
  );
}
