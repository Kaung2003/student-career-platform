import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api";
import { inputClass } from "./Field";
import { useI18n } from "../../i18n/I18nContext";

type UploadType = "resume" | "transcript" | "project-image";

// Asked once per page load and shared by every upload field.
let storageStatus: Promise<boolean> | null = null;
function uploadsAvailable(): Promise<boolean> {
  storageStatus ??= api
    .get<{ configured: boolean }>("/uploads/status")
    .then((res) => res.configured)
    .catch(() => {
      storageStatus = null; // try again next time
      return false;
    });
  return storageStatus;
}

export function FileUploadField({
  value,
  onChange,
  uploadType,
  placeholder,
  accept,
}: {
  value: string;
  onChange: (url: string) => void;
  uploadType: UploadType;
  placeholder?: string;
  accept?: string;
}) {
  const { t } = useI18n();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Hidden until the server confirms storage works, so there's never a button that can only fail.
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let active = true;
    void uploadsAvailable().then((ok) => active && setAvailable(ok));
    return () => {
      active = false;
    };
  }, []);

  async function handleFile(file: File) {
    setError(null);
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("type", uploadType);
      const res = await api.upload<{ url: string }>("/uploads", formData);
      onChange(res.url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.uploadFailed"));
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  return (
    <div>
      <div className="flex gap-2">
        <input
          type="text"
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={inputClass}
        />
        {available && (
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            disabled={uploading}
            className="shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {uploading ? t("common.uploading") : t("common.upload")}
          </button>
        )}
        <input
          ref={fileInput}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void handleFile(file);
          }}
        />
      </div>
      {!available && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t("common.uploadUnavailable")}</p>}
      {error && <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}
