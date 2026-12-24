import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useOverflowCue } from './useOverflowCue.js';

function Probe() {
  const cue = useOverflowCue();
  return (
    <div>
      <div ref={cue.ref} data-testid="scroller">
        <span>content</span>
      </div>
      <output data-testid="state">{`${cue.overflow}/${cue.atEnd}`}</output>
    </div>
  );
}

function sizes(el, { scrollWidth, clientWidth, scrollLeft }) {
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
  Object.defineProperty(el, 'scrollLeft', { configurable: true, writable: true, value: scrollLeft });
}

afterEach(cleanup);

describe('useOverflowCue', () => {
  it('reports no overflow when the content fits', () => {
    const proto = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(300);
    const cw = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    render(<Probe />);
    expect(screen.getByTestId('state').textContent).toBe('false/true');
    proto.mockRestore();
    cw.mockRestore();
  });

  it('reports overflow, then reaching the end after scrolling', () => {
    const sw = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(600);
    const cw = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    render(<Probe />);
    const scroller = screen.getByTestId('scroller');
    sizes(scroller, { scrollWidth: 600, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      fireEvent.scroll(scroller);
    });
    expect(screen.getByTestId('state').textContent).toBe('true/false');
    scroller.scrollLeft = 150;
    act(() => {
      fireEvent.scroll(scroller);
    });
    expect(screen.getByTestId('state').textContent).toBe('true/false');
    scroller.scrollLeft = 300;
    act(() => {
      fireEvent.scroll(scroller);
    });
    expect(screen.getByTestId('state').textContent).toBe('true/true');
    sw.mockRestore();
    cw.mockRestore();
  });
});
