/**
 * Récupère le PDF signé d'une submission DocuSeal via la clé API serveur.
 * Évite d'ouvrir la console DocuSeal (qui renvoie {"error":"Not authorized"}
 * pour quiconque n'a pas de compte sur l'espace Glow Up).
 */

const DOCUSEAL_API_BASE = "https://api.docuseal.com";

type DocuSealDocumentsResponse = {
  documents?: Array<{ url?: string | null; name?: string | null }>;
};

type DocuSealSubmissionResponse = {
  combined_document_url?: string | null;
  documents?: Array<{ url?: string | null }>;
  status?: string | null;
};

function isPdfBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf.subarray(0, 4).toString("utf8") === "%PDF";
}

async function fetchPdfBytes(url: string, apiKey: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, {
      headers: { "X-Auth-Token": apiKey },
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return isPdfBuffer(buf) ? buf : null;
  } catch {
    return null;
  }
}

export type DocusealSignedPdfResult =
  | { ok: true; buffer: Buffer }
  | { ok: false; status: number; error: string };

/** Télécharge le PDF final (ou partiel merge) d'une submission DocuSeal. */
export async function fetchDocusealSignedPdf(
  submissionId: string
): Promise<DocusealSignedPdfResult> {
  const apiKey = process.env.DOCUSEAL_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, status: 503, error: "DocuSeal n'est pas configuré (DOCUSEAL_API_KEY)" };
  }

  const id = submissionId.trim();
  if (!id) {
    return { ok: false, status: 400, error: "Aucune soumission DocuSeal liée" };
  }

  // 1) Endpoint documents (PDF final une fois la submission completed)
  const docsRes = await fetch(
    `${DOCUSEAL_API_BASE}/submissions/${encodeURIComponent(id)}/documents?merge=true`,
    { headers: { "X-Auth-Token": apiKey } }
  );
  if (docsRes.ok) {
    const data = (await docsRes.json()) as DocuSealDocumentsResponse;
    const url = data.documents?.[0]?.url?.trim();
    if (url) {
      const buf = await fetchPdfBytes(url, apiKey);
      if (buf) return { ok: true, buffer: buf };
    }
  } else if (docsRes.status === 403 || docsRes.status === 401) {
    const text = await docsRes.text().catch(() => "");
    console.error("DocuSeal documents Not authorized:", docsRes.status, text);
    return {
      ok: false,
      status: 502,
      error:
        "DocuSeal refuse l'accès à cette soumission (clé API ou compte). Contactez un admin Glow Up.",
    };
  }

  // 2) Fallback : détail submission (combined_document_url)
  const subRes = await fetch(`${DOCUSEAL_API_BASE}/submissions/${encodeURIComponent(id)}`, {
    headers: { "X-Auth-Token": apiKey },
  });
  if (!subRes.ok) {
    const text = await subRes.text().catch(() => "");
    console.error("DocuSeal GET submission:", subRes.status, text);
    if (subRes.status === 403 || subRes.status === 401) {
      return {
        ok: false,
        status: 502,
        error:
          "DocuSeal refuse l'accès à cette soumission (clé API ou compte). Contactez un admin Glow Up.",
      };
    }
    return {
      ok: false,
      status: 502,
      error: "Impossible de récupérer la soumission DocuSeal.",
    };
  }

  const submission = (await subRes.json()) as DocuSealSubmissionResponse;
  const fallbackUrl =
    submission.combined_document_url?.trim() ||
    submission.documents?.[0]?.url?.trim() ||
    "";
  if (!fallbackUrl) {
    return {
      ok: false,
      status: 404,
      error:
        "PDF signé introuvable sur DocuSeal (signature peut-être encore incomplète).",
    };
  }

  const buf = await fetchPdfBytes(fallbackUrl, apiKey);
  if (!buf) {
    return {
      ok: false,
      status: 502,
      error: "Le fichier DocuSeal n'est pas un PDF valide ou est inaccessible.",
    };
  }
  return { ok: true, buffer: buf };
}
