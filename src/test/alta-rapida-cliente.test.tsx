import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cliente, Plan } from "@/kontia/services/panelVentasService";

const mockAltaCompleta = vi.fn();
const mockCargarCatalogo = vi.fn();

vi.mock("@/kontia/services/panelVentasService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/panelVentasService")>();
  return {
    ...actual,
    altaCompletaCliente: (...args: unknown[]) => mockAltaCompleta(...args),
    cargarCatalogoOficial: (...args: unknown[]) => mockCargarCatalogo(...args),
  };
});

import { AltaRapidaClienteModal } from "@/kontia/components/ventas/AltaRapidaClienteModal";

const PLANES: Plan[] = [
  {
    id: "plan-despacho",
    name: "Despacho",
    description: "Hasta 15 RFC",
    monthlyPriceCents: 99000,
    active: true,
    sortOrder: 1,
  },
];

const EXISTENTES: Cliente[] = [
  {
    id: "cli-existente",
    displayName: "Despacho Norte",
    legalName: null,
    rfc: "DNO200101AA1",
    email: null,
    phone: null,
    notes: null,
    status: "active",
    createdAt: "2026-01-01T00:00:00Z",
  },
];

describe("AltaRapidaClienteModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("advierte duplicados, guarda cliente con plan y muestra ficha SPEI lista", async () => {
    mockAltaCompleta.mockResolvedValue({
      cliente: {
        id: "cli-nuevo",
        displayName: "Despacho Sur",
        legalName: "SUR CONTADORES SC",
        rfc: "SCO210505BB2",
        email: "pagos@sur.mx",
        phone: "4175551234",
        notes: null,
        status: "active",
        createdAt: "2026-12-24T00:00:00Z",
      },
      suscripcion: {
        id: "sub-nuevo",
        clientId: "cli-nuevo",
        planId: "plan-despacho",
        monthlyPriceCents: 99000,
        billingDay: 15,
        startDate: "2026-12-24",
        status: "active",
        discountType: "none",
        discountValue: 0,
      },
      primerCargo: {
        id: "fe123456-7890-1111-2222-333344445555",
        clientId: "cli-nuevo",
        subscriptionId: "sub-nuevo",
        planId: "plan-despacho",
        period: "2026-12-01",
        concept: "Despacho",
        planName: "Despacho",
        subtotalCents: 99000,
        discountType: "none",
        discountValue: 0,
        discountCents: 0,
        totalCents: 99000,
        paidCents: 0,
        dueDate: "2026-12-15",
        status: "pending",
        notes: null,
        createdAt: "2026-12-24T00:00:00Z",
      },
    });

    const onSaved = vi.fn().mockResolvedValue(undefined);
    const onNotify = vi.fn();
    const onClose = vi.fn();

    render(
      <AltaRapidaClienteModal
        open={true}
        onClose={onClose}
        planes={PLANES}
        clientesExistentes={EXISTENTES}
        onSaved={onSaved}
        onNotify={onNotify}
      />,
    );

    const nombreInput = screen.getByPlaceholderText(/Nombre del cliente o despacho/i);
    fireEvent.change(nombreInput, { target: { value: "Despacho Norte" } });
    expect(screen.getByText(/Ya existe un cliente parecido/i)).toBeInTheDocument();

    fireEvent.change(nombreInput, { target: { value: "Despacho Sur" } });
    fireEvent.change(screen.getByPlaceholderText(/Razón social/i), {
      target: { value: "SUR CONTADORES SC" },
    });
    fireEvent.change(screen.getByPlaceholderText(/RFC/i), {
      target: { value: "sco210505bb2" },
    });
    fireEvent.change(screen.getByPlaceholderText(/Correo electrónico/i), {
      target: { value: "pagos@sur.mx" },
    });
    fireEvent.change(screen.getByPlaceholderText(/WhatsApp \/ Teléfono/i), {
      target: { value: "4175551234" },
    });

    fireEvent.change(screen.getByRole("combobox", { name: "Plan" }), {
      target: { value: "plan-despacho" },
    });

    fireEvent.click(screen.getByRole("button", { name: /Guardar cliente/i }));

    await waitFor(() => {
      expect(mockAltaCompleta).toHaveBeenCalledWith(
        expect.objectContaining({
          displayName: "Despacho Sur",
          rfc: "SCO210505BB2",
          planId: "plan-despacho",
          monthlyPriceCents: 99000,
          generarPrimerCargo: true,
        }),
      );
      expect(screen.getByText(/Cliente guardado en la base de datos/i)).toBeInTheDocument();
      expect(screen.getByText("KNT-202612-FE1234")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Enviar por WhatsApp/i })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Enviar por correo/i })).toBeInTheDocument();
    });
  });

  it("permite dar de alta solo el cliente sin activar suscripción", async () => {
    mockAltaCompleta.mockResolvedValue({
      cliente: {
        id: "cli-solo",
        displayName: "Cliente Rápido",
        legalName: null,
        rfc: null,
        email: null,
        phone: null,
        notes: null,
        status: "active",
        createdAt: "2026-12-24T00:00:00Z",
      },
      suscripcion: null,
      primerCargo: null,
    });

    render(
      <AltaRapidaClienteModal
        open={true}
        onClose={vi.fn()}
        planes={PLANES}
        clientesExistentes={EXISTENTES}
        onSaved={vi.fn().mockResolvedValue(undefined)}
        onNotify={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(/Nombre del cliente o despacho/i), {
      target: { value: "Cliente Rápido" },
    });
    fireEvent.click(screen.getByLabelText(/Activar suscripción ahora/i));
    fireEvent.click(screen.getByRole("button", { name: /Guardar cliente/i }));

    await waitFor(() => {
      expect(mockAltaCompleta).toHaveBeenCalledWith({
        displayName: "Cliente Rápido",
      });
      expect(screen.getByText(/Registrado sin suscripción recurrente/i)).toBeInTheDocument();
    });
  });
});
