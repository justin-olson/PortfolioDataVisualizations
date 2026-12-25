import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { color as d3color, interpolateLab, piecewise } from 'd3';
import Heatmap, { inkFor, STOPS } from './Heatmap.jsx';
import RiskTable from './RiskTable.jsx';
import fixtures from '../test/fixtures/demo-responses.json';

afterEach(cleanup);

function setup(extra = {}) {
  const onSelect = vi.fn();
  const a = fixtures.analyze;
  render(
    <Heatmap
      symbols={a.symbols}
      correlation={a.correlation}
      reason={null}
      block={a.baseline}
      selected={null}
      onSelect={onSelect}
      {...extra}
    />,
  );
  return { onSelect, grid: screen.getByRole('grid', { name: 'Correlation heatmap' }) };
}

describe('heatmap grid structure', () => {
  it('owns only rows; axis buttons live in rowheaders; columns have columnheaders', () => {
    const { grid } = setup();
    const n = fixtures.analyze.symbols.length;
    // Nothing but rows is a direct (non-generic) child of the grid.
    const owned = [...grid.querySelectorAll('[role]')].filter((el) => el.parentElement.closest('[role]') === grid);
    expect(owned.length).toBeGreaterThan(0);
    expect(owned.every((el) => el.getAttribute('role') === 'row')).toBe(true);
    expect(grid.querySelectorAll('[role="row"]')).toHaveLength(n + 1); // header row + one per holding
    expect(grid.querySelectorAll('[role="columnheader"]')).toHaveLength(n);
    const rowheaders = grid.querySelectorAll('[role="rowheader"]');
    expect(rowheaders).toHaveLength(n);
    for (const rh of rowheaders) expect(within(rh).getAllByRole('button')).toHaveLength(1);
    // Every button is inside a rowheader, none directly under the grid or a row.
    for (const b of grid.querySelectorAll('[role="button"]')) expect(b.closest('[role="rowheader"]')).not.toBeNull();
    expect(grid.querySelectorAll('[role="gridcell"]')).toHaveLength(n * n);
  });

  it('still selects from an axis button and from a column header, and keeps arrow keys', () => {
    const { grid, onSelect } = setup();
    const first = fixtures.analyze.symbols;
    const btn = within(grid).getAllByRole('button')[0];
    fireEvent.click(btn);
    expect(onSelect).toHaveBeenCalledTimes(1);
    const header = grid.querySelectorAll('[role="columnheader"]')[1];
    fireEvent.click(header.querySelector('text'));
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(first).toContain(header.getAttribute('aria-label'));
    const cells = grid.querySelectorAll('[role="gridcell"]');
    cells[0].focus();
    fireEvent.keyDown(cells[0], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cells[1]);
  });
});

describe('heatmap scroll hint', () => {
  it('shows only while the heatmap overflows and is not scrolled to the end', async () => {
    const sw = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(900);
    const cw = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300);
    const { container } = render(
      <Heatmap
        symbols={fixtures.analyze.symbols}
        correlation={fixtures.analyze.correlation}
        reason={null}
        block={fixtures.analyze.baseline}
        selected={null}
        onSelect={() => {}}
      />,
    );
    const note = await screen.findByText(/Scroll sideways to see all 5 holdings\./);
    expect(note).not.toHaveClass('done');
    expect(container.querySelector('.scroll-cue')).toHaveClass('more');
    const wrap = container.querySelector('.heatmap-wrap');
    Object.defineProperty(wrap, 'scrollLeft', { configurable: true, writable: true, value: 600 });
    fireEvent.scroll(wrap);
    await vi.waitFor(() => expect(note).toHaveClass('done'));
    expect(note).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('.scroll-cue')).not.toHaveClass('more');
    sw.mockRestore();
    cw.mockRestore();
  });

  it('shows no hint when the heatmap fits', () => {
    render(
      <Heatmap
        symbols={fixtures.analyze.symbols}
        correlation={fixtures.analyze.correlation}
        reason={null}
        block={fixtures.analyze.baseline}
        selected={null}
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByText(/Scroll sideways/)).not.toBeInTheDocument();
  });
});

describe('stacked-table labels', () => {
  it('puts a data-label on each value cell of the risk table, matching its column header', () => {
    render(<RiskTable block={fixtures.analyze.baseline} selected={null} onSelect={() => {}} />);
    const headers = screen.getAllByRole('columnheader').map((h) => h.textContent.trim());
    const row = screen.getAllByRole('row')[1];
    const labels = [...row.querySelectorAll('td[data-label]')].map((td) => td.getAttribute('data-label'));
    expect(labels).toEqual(['Weight', 'Standalone volatility', 'Contribution to volatility (pp)', 'Share of risk']);
    for (const l of labels) expect(headers).toContain(l);
    // The bars cell is the one without a label (decorative).
    expect(row.querySelector('td.c-bars').hasAttribute('data-label')).toBe(false);
  });
});

describe('heatmap cell ink', () => {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [n >> 16, (n >> 8) & 255, n & 255].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  it('reaches 4.5:1 on every grey fill, in both schemes', () => {
    for (const scheme of ['light', 'dark']) {
      for (let v = 0; v < 256; v++) {
        const fill = `#${v.toString(16).padStart(2, '0').repeat(3)}`;
        const a = lum(fill);
        const b = lum(inkFor(fill, scheme));
        expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("reaches 4.5:1 on every fill of the heatmap's own colour scale, from -1 to +1 in steps of 0.01", () => {
    for (const scheme of ['light', 'dark']) {
      const color = piecewise(interpolateLab, STOPS[scheme]);
      for (let k = -100; k <= 100; k++) {
        const r = k / 100; // k = 0 is the gray midpoint
        const fill = d3color(color((r + 1) / 2)).formatHex();
        const a = lum(fill);
        const b = lum(inkFor(fill, scheme));
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        expect(ratio, `${scheme} r=${r} fill ${fill}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
