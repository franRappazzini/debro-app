"use client";
import { useState } from "react";
import Image from "next/image";

export default function AssetLogo({ src, name, size = 32 }: { src?: string | null; name: string; size?: number }) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const [loadedSource, setLoadedSource] = useState<string | null>(null);
  return <span className="broker-assetLogo" style={{ width: size, height: size }} aria-hidden="true">
    <span>{name.trim().charAt(0).toUpperCase()}</span>
    {src && failedSource !== src && <Image src={src} alt="" width={size} height={size} unoptimized style={{ visibility: loadedSource === src ? "visible" : "hidden" }} onLoad={() => setLoadedSource(src)} onError={event => { event.currentTarget.style.visibility = "hidden"; setFailedSource(src); }} />}
  </span>;
}
