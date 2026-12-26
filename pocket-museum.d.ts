export interface PocketMuseumDetail {
  /** Number of the picture, from 0. -1 when you are on the floor. */
  index: number
  image: HTMLImageElement | null
}

export class PocketMuseum extends HTMLElement {
  /** The images, in the order they hang now. */
  readonly images: HTMLImageElement[]
  /** The number of the picture you stand at, from 0. */
  readonly index: number
  /** True on the ramp, false on the floor. */
  readonly walking: boolean
  /** Walk to a picture: its number, or the image itself. */
  go(to: number | HTMLImageElement): void
  /** Go down to the floor and look up at all of them. */
  up(): void
  /** Hang the same pictures in a new order. */
  hang(order: ((a: HTMLImageElement, b: HTMLImageElement) => number) | Iterable<HTMLImageElement>): void
}

declare global {
  interface HTMLElementTagNameMap {
    'pocket-museum': PocketMuseum
  }
}
