import type { NextRequest } from "next/server";
import { getDb } from "@/db/client";
import { coachAccess } from "@/lib/auth";
import { servePhoto } from "@/lib/photos/serve";
import { openPhotoStore } from "@/lib/photos/open-store";

export async function GET(request: NextRequest, { params }: { params: Promise<{ sha256: string }> }) {
  const { sha256 } = await params;
  return servePhoto(sha256, request.nextUrl.searchParams.get("size"), { access: coachAccess, db: getDb, store: () => openPhotoStore() });
}
