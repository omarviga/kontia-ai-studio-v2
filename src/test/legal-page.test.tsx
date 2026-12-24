import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import LegalPage from "@/kontia/pages/LegalPage";

describe("LegalPage", () => {
  it("muestra términos alineados al contrato marco de PROTEUS DIGITAL MEDIA, S.A.S.", () => {
    const { container } = render(
      <MemoryRouter>
        <LegalPage tipo="terminos" />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: /Términos y condiciones de uso/i })).toBeTruthy();
    expect(screen.getAllByText(/PROTEUS DIGITAL MEDIA, S\.A\.S\./i).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(screen.getByText(/PDM200828LC2/i)).toBeTruthy();
    expect(screen.getAllByText(/Acámbaro, Guanajuato/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/no emite ni timbra CFDI/i)).toBeTruthy();
    expect(screen.getByText(/99\.5% mensual/i)).toBeTruthy();
    expect(screen.getByText(/72 horas/i)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Aviso de privacidad integral/i })).toBeTruthy();
    expect(container.textContent ?? "").not.toMatch(/por completar/i);
  });

  it("muestra aviso de privacidad con subencargados del Anexo B y LFPDPPP 2025", () => {
    const { container } = render(
      <MemoryRouter>
        <LegalPage tipo="privacidad" />
      </MemoryRouter>,
    );

    expect(screen.getByRole("heading", { name: /Aviso de privacidad integral/i })).toBeTruthy();
    expect(screen.getByText(/Supabase Inc\./i)).toBeTruthy();
    expect(screen.getByText(/Vercel Inc\./i)).toBeTruthy();
    expect(screen.getByText(/GitHub Inc\./i)).toBeTruthy();
    expect(screen.getByText(/Secretaría Anticorrupción y Buen Gobierno/i)).toBeTruthy();
    expect(screen.getAllByText(/20 días hábiles/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText(/15 días hábiles/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/openid/i)).toBeTruthy();
    expect(container.textContent ?? "").not.toMatch(/\bINAI\b/);
    expect(container.textContent ?? "").not.toMatch(/por completar/i);
  });
});
