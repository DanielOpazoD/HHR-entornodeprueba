// @vitest-environment jsdom
import fs from 'node:fs';
import {
  CensusOptionsMenu,
  CensusOptionsMenuSection,
} from '@/components/layout/date-strip/CensusOptionsMenu';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it } from 'vitest';

// The app's own unlayered rules for the panel, read from the stylesheet the bundle ships.
const PANEL_RULE = /^\[data-census-options-panel\][^{]*\{[^}]*\}/gm;
const panelRules = () => fs.readFileSync('src/index.css', 'utf8').match(PANEL_RULE) ?? [];

describe('CensusOptionsMenu', () => {
  describe('sections and stylesheet', () => {
    it('focuses the first enabled action through headed sections, portaled ones included', async () => {
      const user = userEvent.setup();
      function Fixture() {
        const [target, setTarget] = useState<HTMLDivElement | null>(null);
        const portaled = <button data-census-menu-action>Camas</button>;
        return (
          <>
            <CensusOptionsMenu>
              <CensusOptionsMenuSection title="Vistas clínicas">
                <button disabled data-census-menu-action>
                  Explorador clínico
                </button>
              </CensusOptionsMenuSection>
              <CensusOptionsMenuSection title="Herramientas del día">
                <div ref={setTarget} />
                <button data-census-menu-action>Conflictos HHR</button>
              </CensusOptionsMenuSection>
            </CensusOptionsMenu>
            {target && createPortal(portaled, target)}
          </>
        );
      }
      render(<Fixture />);
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      await user.click(trigger);
      const panel = screen.getByRole('group', { name: 'Opciones del censo' });
      const tools = within(panel).getByRole('group', { name: 'Herramientas del día' });
      expect(within(panel).getByRole('group', { name: 'Vistas clínicas' })).toBeVisible();
      expect(within(tools).getByRole('button', { name: 'Camas' })).toHaveFocus();
      await user.tab();
      expect(within(tools).getByRole('button', { name: 'Conflictos HHR' })).toHaveFocus();
      await user.tab({ shift: true });
      await user.tab({ shift: true });
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('closes on Escape and Tab from a portaled entry, as for its own entries', async () => {
      const user = userEvent.setup();
      function Fixture() {
        const [target, setTarget] = useState<HTMLDivElement | null>(null);
        const portaled = <button data-census-menu-action>Limpiar datos del día</button>;
        return (
          <>
            <CensusOptionsMenu>
              <CensusOptionsMenuSection title="Herramientas del día">
                <div ref={setTarget} />
              </CensusOptionsMenuSection>
            </CensusOptionsMenu>
            {target && createPortal(portaled, target)}
            <button>Después</button>
          </>
        );
      }
      render(<Fixture />);
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      await user.click(trigger);
      expect(screen.getByRole('button', { name: 'Limpiar datos del día' })).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await user.click(trigger);
      await user.tab();
      expect(screen.getByRole('button', { name: 'Después' })).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('styles entries from an unlayered rule without !important or color-mix()', () => {
      render(
        <CensusOptionsMenu>
          <button data-census-menu-action>Camas</button>
        </CensusOptionsMenu>
      );
      fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
      const panel = screen.getByRole('group', { name: 'Opciones del censo' });
      expect(panel).toHaveAttribute('data-census-options-panel', '');
      expect(panel.className).not.toContain('!');
      expect(panel.className).not.toContain('[&');
      const rules = panelRules();
      expect(rules.length).toBeGreaterThanOrEqual(5);
      for (const rule of rules) {
        expect(rule).not.toContain('!important');
        expect(rule).not.toContain('color-mix(');
      }
    });

    it('hides a section without actions, heading included, with the app stylesheet', () => {
      const style = document.createElement('style');
      style.textContent = panelRules().join('\n');
      document.head.append(style);
      try {
        render(
          <CensusOptionsMenu>
            <CensusOptionsMenuSection title="Vistas clínicas">
              <div />
            </CensusOptionsMenuSection>
            <CensusOptionsMenuSection title="Herramientas del día">
              <button data-census-menu-action>Camas</button>
            </CensusOptionsMenuSection>
          </CensusOptionsMenu>
        );
        fireEvent.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
        expect(screen.getByText('Vistas clínicas')).not.toBeVisible();
        expect(screen.queryByRole('group', { name: 'Vistas clínicas' })).not.toBeInTheDocument();
        expect(screen.getByText('Herramientas del día')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Camas' })).toBeVisible();
      } finally {
        style.remove();
      }
    });
  });

  describe('CensusOptionsMenu', () => {
    it('closes when Shift+Tab returns to the trigger without breaking click-to-close', async () => {
      const user = userEvent.setup();
      render(
        <CensusOptionsMenu>
          <button data-census-menu-action>Buscar</button>
        </CensusOptionsMenu>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      await user.click(trigger);
      await user.tab({ shift: true });
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await user.click(trigger);
      await user.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('focuses the first enabled action and closes when Tab leaves the options', async () => {
      const user = userEvent.setup();
      render(
        <>
          <CensusOptionsMenu>
            <button disabled data-census-menu-action>
              Esperar
            </button>
            <button data-census-menu-action>Buscar</button>
            <button data-census-menu-action>Laboratorio</button>
          </CensusOptionsMenu>
          <button>Después</button>
        </>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      await user.tab();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('button', { name: 'Buscar' })).toHaveFocus();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Laboratorio' })).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await user.tab();
      expect(screen.getByRole('button', { name: 'Después' })).toHaveFocus();
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('does not steal focus for Escape bubbling from an owned dialog portal', async () => {
      const user = userEvent.setup();
      function DialogOwner() {
        const [open, setOpen] = useState(false);
        return (
          <>
            <button data-census-menu-action onClick={() => setOpen(true)}>
              Abrir
            </button>
            {open &&
              createPortal(
                <div role="dialog">
                  <button>Dentro del visor</button>
                </div>,
                document.body
              )}
          </>
        );
      }
      render(
        <CensusOptionsMenu>
          <DialogOwner />
        </CensusOptionsMenu>
      );
      await user.click(screen.getByRole('button', { name: 'Más opciones del censo' }));
      await user.click(screen.getByRole('button', { name: 'Abrir' }));
      const dialogButton = screen.getByRole('button', { name: 'Dentro del visor' });
      await user.click(dialogButton);
      await user.keyboard('{Escape}');
      expect(dialogButton).toHaveFocus();
    });

    it('closes with Escape and restores trigger focus', () => {
      render(
        <CensusOptionsMenu>
          <button data-census-menu-action>Buscar</button>
        </CensusOptionsMenu>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      fireEvent.click(trigger);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Buscar' }), { key: 'Escape' });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(trigger).toHaveFocus();
    });

    it('closes for a portaled action without unmounting its opened dialog', () => {
      function Fixture() {
        const [target, setTarget] = useState<HTMLDivElement | null>(null);
        const [open, setOpen] = useState(false);
        return (
          <>
            <CensusOptionsMenu>
              <div ref={setTarget} />
            </CensusOptionsMenu>
            {target &&
              createPortal(
                <button data-census-menu-action onClick={() => setOpen(true)}>
                  Abrir
                </button>,
                target
              )}
            {open && createPortal(<div role="dialog">Visor</div>, document.body)}
          </>
        );
      }
      render(<Fixture />);
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Abrir' }));
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByRole('dialog')).toBeVisible();
    });

    it('keeps disabled options inert and closes on outside click', () => {
      render(
        <CensusOptionsMenu>
          <button disabled data-census-menu-action>
            Esperar
          </button>
        </CensusOptionsMenu>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('button', { name: 'Esperar' }));
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      fireEvent.mouseDown(document.body);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('focuses and closes link actions identically to button actions', () => {
      render(
        <CensusOptionsMenu>
          <a
            href="/documentos/pendientes"
            data-census-menu-action
            onClick={event => event.preventDefault()}
          >
            Pendientes Eloísa
          </a>
        </CensusOptionsMenu>
      );
      const trigger = screen.getByRole('button', { name: 'Más opciones del censo' });
      fireEvent.click(trigger);
      const panel = screen.getByRole('group', { name: 'Opciones del censo' });
      expect(panel).toHaveClass('overflow-y-auto');
      const link = screen.getByRole('link', { name: 'Pendientes Eloísa' });
      expect(link).toHaveFocus();
      fireEvent.click(link);
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });
  });
});
