/*
 * <listing-slider> custom element.
 * Each instance only queries its own subtree, so any number can share a page.
 * The browser calls connected/disconnectedCallback when the Theme Editor re-renders a section,
 * so listeners are attached and removed without any global event handling.
 */
if (!customElements.get('listing-slider')) {
  customElements.define(
    'listing-slider',
    class ListingSlider extends HTMLElement {
      connectedCallback() {
        this.track = this.querySelector('[data-track]');
        this.arrows = this.querySelector('[data-arrows]');
        if (!this.track || !this.arrows) return;

        this.prev = this.arrows.querySelector('[data-prev]');
        this.next = this.arrows.querySelector('[data-next]');
        this.listeners = new AbortController();
        const { signal } = this.listeners;

        this.prev.addEventListener('click', () => this.move(-1), { signal });
        this.next.addEventListener('click', () => this.move(1), { signal });
        this.track.addEventListener('scroll', () => this.scheduleUpdate(), { signal, passive: true });

        this.resizeObserver = new ResizeObserver(() => this.scheduleUpdate());
        this.resizeObserver.observe(this.track);
      }

      disconnectedCallback() {
        this.listeners?.abort();
        this.resizeObserver?.disconnect();
        cancelAnimationFrame(this.frame);
        this.frame = null;
      }

      /* Scrolls by one visible page. CSS scroll snapping aligns the result to a card. */
      move(direction) {
        this.track.scrollBy({ left: direction * this.track.clientWidth });
      }

      scheduleUpdate() {
        if (this.frame) return;
        this.frame = requestAnimationFrame(() => {
          this.frame = null;
          this.update();
        });
      }

      update() {
        const { scrollLeft, scrollWidth, clientWidth } = this.track;
        const maxScroll = scrollWidth - clientWidth;

        // Arrows are pointless when every card already fits.
        this.arrows.hidden = maxScroll <= 1;
        // 1px tolerance covers fractional scroll positions on zoomed or high-density screens.
        this.prev.disabled = scrollLeft <= 1;
        this.next.disabled = scrollLeft >= maxScroll - 1;
      }
    },
  );
}
