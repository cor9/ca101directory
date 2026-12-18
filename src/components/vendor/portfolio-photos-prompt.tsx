import Link from "next/link";

type PromptListing = {
  id: string;
  listing_name?: string | null;
  plan?: string | null;
  comped?: boolean | null;
  gallery?: string | null;
};

const isPaid = (l: PromptListing) =>
  Boolean(l.comped) || /pro|premium/i.test(l.plan || "");

const hasGallery = (l: PromptListing) => {
  const g = (l.gallery || "").trim();
  return g !== "" && g !== "[]" && g !== "null";
};

/**
 * Prompts paid (Pro) members who have not uploaded any portfolio photos to do
 * so. Photo management already exists in the listing editor; it was just hard
 * to find. Listings with photos rank above placeholder cards in the directory,
 * so this matters for the visibility members are paying for.
 */
export function PortfolioPhotosPrompt({
  listings,
}: { listings: PromptListing[] }) {
  const target = listings.find((l) => isPaid(l) && !hasGallery(l));
  if (!target) return null;

  return (
    <div
      className="bg-card rounded-lg p-6 border border-accent-lemon/30"
      data-testid="portfolio-photos-prompt"
    >
      <h2 className="text-lg font-semibold text-foreground mb-1">
        Add your portfolio photos
      </h2>
      <p className="text-sm text-foreground/80 mb-3">
        Your Pro plan includes up to 12 portfolio photos
        {target.listing_name ? ` for ${target.listing_name}` : ""}. Listings
        with photos are shown ahead of listings without them, so adding yours is
        the quickest way to get the visibility you are paying for.
      </p>
      <ol className="text-sm text-foreground/80 list-decimal ml-5 mb-4 space-y-1">
        <li>Click the button below to open your listing editor.</li>
        <li>
          Find <strong>Gallery Images</strong> and drag photos in, or click to
          choose them (JPG, PNG, WebP or HEIC, up to 10 MB each).
        </li>
        <li>
          Click <strong>Save</strong> at the bottom of the page.
        </li>
      </ol>
      <Link
        href={`/dashboard/vendor/listing/${target.id}/enhance#portfolio-photos`}
        className="inline-block rounded-md bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-800"
      >
        Add portfolio photos
      </Link>
    </div>
  );
}
