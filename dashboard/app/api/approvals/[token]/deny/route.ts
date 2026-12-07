import { NextResponse } from "next/server";
import { resolveAction } from "../../../../lib/store";
import { authenticateRequest } from "../../../../lib/rbac";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ token: string }> }
) {
  const auth = authenticateRequest(req, "approvals:deny");
  if ("error" in auth) return auth.error;

  const { token } = await params;
  try {
    const updated = await resolveAction(token, "denied", {
      id: auth.identity.id,
      name: auth.identity.username,
      role: auth.identity.role,
    });
    return NextResponse.json(updated);
  } catch (err) {
    const message = (err as Error).message;
    const status = message.includes("not found") ? 404 : 409;
    return NextResponse.json({ error: message }, { status });
  }
}
