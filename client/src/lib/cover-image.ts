// Blog cover images. The server's copy of a page and the app must ask for exactly the same URL, so
// the image the browser fetched for the server copy is the one the app shows.

export const CARD_COVER = { width: 800, height: 450 };
export const POST_COVER = { width: 1200, height: 600 };

interface SizableImage {
  width(value: number): SizableImage;
  height(value: number): SizableImage;
  auto(value: 'format'): SizableImage;
  url(): string;
}

/** WebP or AVIF where the browser accepts it: the covers are uploaded as PNGs of 1 MB and more. */
export function coverImageUrl(image: SizableImage, size: { width: number; height: number }) {
  return image.width(size.width).height(size.height).auto('format').url();
}
