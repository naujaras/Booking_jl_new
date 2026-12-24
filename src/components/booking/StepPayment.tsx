import { useState, useEffect, useCallback, useRef } from "react";
import { CreditCard, Smartphone, Building2, ChevronDown, ChevronUp, ExternalLink, Loader2, Copy, Check, AlertCircle, RefreshCw, CheckCircle2, AlertTriangle, Shield, Info, Wallet, Landmark } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import {
  BookingData,
  calculateTotalPrice,
  calculateInsurancePrice,
  getRoomById,
  getJornadaForRoom,
  getEffectiveEmail,
  createBooking,
  sendFinalRegistroWebhook,
  verifySlotStillAvailableForClient
} from "@/lib/bookingConfig";

const N8N_STRIPE_WEBHOOK = "/api/n8n/6712f3f0-db51-4e53-8f97-7f9ce46d3119";
const N8N_PAYMENT_STATUS_WEBHOOK = "/api/n8n/6218e434-d177-4bf9-8699-f03bddaa7983";
const BIZUM_PHONE = "679 96 82 09";
const WHATSAPP_PHONE = "34677222166";
const IBAN = "ES59 0182 6795 3702 0165 5693";
const TITULAR_CUENTA = "PORTIALDI SOCIEDAD LTDA.";
const POLLING_INTERVAL = 60000; // 1 minuto
const MAX_ATTEMPTS = 10; // 10 intentos = 10 minutos

interface StepPaymentProps {
  booking: BookingData;
  onBack: () => void;
  onNext: () => void;
  onReset: () => void;
  onPendingVerification: () => void;
  onBookingCreated?: (paymentUrl?: string, contractUrl?: string, bookingId?: string) => void;
}

type PaymentMethod = "card" | "bizum" | "transfer" | "cajero" | null;
// Se añade el estado "slot_taken" para bloquear el proceso de pago si el tramo horario fue ocupado por otro cliente mientras tanto
type PaymentState = "selecting" | "processing" | "waiting" | "timeout" | "completed" | "error" | "slot_taken";

interface PaymentStatusResponse {
  payment_status?: string;
  payment_link_id?: string;
  paid_at?: string;
}

export function StepPayment({ booking, onBack, onNext, onReset, onPendingVerification, onBookingCreated }: StepPaymentProps) {
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>(null);
  const [initStage, setInitStage] = useState<"loading" | "ready" | "error">("loading");
  const requestSentRef = useRef(false);
  const [expandedMethod, setExpandedMethod] = useState<PaymentMethod>("card");
  const [paymentState, setPaymentState] = useState<PaymentState>("selecting");
  const [stripeUrl, setStripeUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [isManualChecking, setIsManualChecking] = useState(false);

  // Nuevo estado para el modal de advertencia de Stripe
  const [showStripeWarning, setShowStripeWarning] = useState(false);
  const [pendingStripeMethod, setPendingStripeMethod] = useState<"card" | "bizum" | "transfer" | null>(null);

  const [cajeroDni, setCajeroDni] = useState("");
  const [cajeroError, setCajeroError] = useState("");

  const userEmail = getEffectiveEmail(booking.clientData.email);
  const totalPrice = calculateTotalPrice(booking);
  const room = booking.room ? getRoomById(booking.room) : null;
  const jornada = booking.room && booking.jornada ? getJornadaForRoom(booking.room, booking.jornada) : null;

  const paymentConcept = `${room?.name || ''} - ${booking.date ? format(booking.date, "dd/MM/yyyy", { locale: es }) : ''} - ${jornada?.name || ''} - ${booking.clientData.arrendadorNombre}`;

  const webhookSentRef = useRef(false);

  // Asegurarnos de enviar el webhook a n8n en el momento que se confirme el pago
  useEffect(() => {
    if (paymentState === "completed" && !webhookSentRef.current) {
      webhookSentRef.current = true;
      const methodStr = selectedMethod === "cajero" ? "Ingreso en Cajero" : "stripe";
      sendFinalRegistroWebhook(booking, false, methodStr);
    }
  }, [paymentState, booking]);

  // --- INICIO CREADO DE RESERVA ---
  useEffect(() => {
    // Si ya tenemos paymentUrl en booking, no la creamos de nuevo
    if (booking.paymentUrl) {
      setInitStage("ready");
      return;
    }

    if (requestSentRef.current) return;
    requestSentRef.current = true;

    const generateBooking = async () => {
      try {
        // Comprobación preventiva en el calendario antes de registrar la pre-reserva final en Excel/Stripe
        const stillAvailable = await verifySlotStillAvailableForClient(booking);
        if (!stillAvailable) {
          setInitStage("ready");
          setPaymentState("slot_taken");
          return;
        }

        const response = await createBooking(booking);

        if (response.success) {
          if (onBookingCreated) {
            onBookingCreated(response.paymentUrl, response.contractUrl, response.bookingId);
          }
          setInitStage("ready");
        } else {
          setErrorMessage(response.message || "Error al solicitar el enlace de pago");
          setInitStage("error");
          setPaymentState("error");
        }
      } catch (error) {
        setErrorMessage("Error de conexión. Por favor, inténtalo de nuevo.");
        setInitStage("error");
        setPaymentState("error");
      }
    };

    generateBooking();
  }, [booking, onBookingCreated]);
  // --- FIN CREADO DE RESERVA ---

  const copyToClipboard = async (text: string, field: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(field);
      setTimeout(() => setCopied(null), 2000);
    } catch (err) {
      console.error("Error copiando al portapapeles:", err);
    }
  };

  const checkPaymentStatus = useCallback(async (isManual = false) => {
    if (isManual) setIsManualChecking(true);

    try {
      const response = await fetch(N8N_PAYMENT_STATUS_WEBHOOK, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: userEmail,
          name: booking.clientData.arrendadorNombre,
          room: room?.name,
          date: booking.date ? format(booking.date, "yyyy-MM-dd") : null,
          jornada: jornada?.name,
          concept: paymentConcept
        }),
      });
      const rawData = await response.json();
      const data: PaymentStatusResponse = Array.isArray(rawData) ? rawData[0] : rawData;

      if (data?.payment_status === "completed") {
        setPaymentState("completed");
        return true;
      }

      if (!isManual) {
        setAttempts(prev => {
          const newAttempts = prev + 1;
          if (newAttempts >= MAX_ATTEMPTS) {
            setPaymentState("timeout");
          }
          return newAttempts;
        });
      }
      return false;
    } catch (error) {
      console.log("Error checking payment status:", error);
      return false;
    } finally {
      if (isManual) setIsManualChecking(false);
    }
  }, [userEmail, booking, room, jornada, paymentConcept]);

  useEffect(() => {
    if (paymentState !== "waiting" || (selectedMethod !== "card" && selectedMethod !== "bizum" && selectedMethod !== "transfer") || attempts >= MAX_ATTEMPTS) return;

    const immediateCheck = setTimeout(() => {
      checkPaymentStatus();
    }, 5000);

    const interval = setInterval(() => {
      if (attempts < MAX_ATTEMPTS) {
        checkPaymentStatus();
      }
    }, POLLING_INTERVAL);

    return () => {
      clearTimeout(immediateCheck);
      clearInterval(interval);
    };
  }, [paymentState, selectedMethod, attempts, checkPaymentStatus]);

  const handleManualCheck = async () => {
    const paid = await checkPaymentStatus(true);
    if (!paid) {
      setErrorMessage("No se ha detectado el pago. Por favor, asegúrate de haber completado el pago.");
      setTimeout(() => setErrorMessage(null), 5000);
    }
  };

  const initiateStripePayment = (method: "card" | "bizum" | "transfer") => {
    setPendingStripeMethod(method);
    setShowStripeWarning(true);
  };

  const executeStripePayment = async () => {
    if (!pendingStripeMethod) return;
    
    setShowStripeWarning(false);
    setPaymentState("processing");
    setSelectedMethod(pendingStripeMethod);
    setAttempts(0);

    try {
      // Validación en tiempo real contra Google Calendar justo antes de abrir la pasarela de Stripe
      const stillAvailable = await verifySlotStillAvailableForClient(booking);
      if (!stillAvailable) {
        setPaymentState("slot_taken");
        return;
      }

      const paymentUrl = booking.paymentUrl;

      if (paymentUrl && paymentUrl !== "undefined") {
        window.location.href = paymentUrl;
        setStripeUrl(paymentUrl);
        setPaymentState("waiting");
      } else {
        throw new Error("No se recibió URL de pago desde la reserva principal.");
      }
    } catch (error) {
      setErrorMessage("Error al cargar el enlace de pago seguro.");
      setPaymentState("error");
    }
  };

  const handleManualMethodSelect = (method: "cajero") => {
    setSelectedMethod(method);
    setPaymentState("waiting");
  };

  const toggleMethod = (method: PaymentMethod) => {
    setExpandedMethod(expandedMethod === method ? null : method);
  };

  if (initStage === "loading") {
    return (
      <div className="space-y-8 text-center py-12">
        <div className="mx-auto w-24 h-24 rounded-full flex items-center justify-center bg-primary/10">
          <Loader2 className="h-12 w-12 text-primary animate-spin" />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-serif font-semibold text-foreground">
            Preparando opciones de pago...
          </h2>
          <p className="text-muted-foreground">
            Buscando y activando tu pasarela de pago seguro.
          </p>
        </div>
      </div>
    );
  }

  if (paymentState === "processing") {
    return (
      <div className="space-y-8 text-center py-12">
        <div className="mx-auto w-24 h-24 rounded-full flex items-center justify-center bg-primary/10">
          <Loader2 className="h-12 w-12 text-primary animate-spin" />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-serif font-semibold text-foreground">
            {selectedMethod === "cajero" ? "Comprobando disponibilidad y saldo..." : "Verificando disponibilidad y preparando pago..."}
          </h2>
          <p className="text-muted-foreground">
            {selectedMethod === "cajero" ? "Por favor, espera mientras verificamos el calendario y tu monedero" : "Por favor, espera mientras comprobamos que el tramo sigue libre"}
          </p>
        </div>
      </div>
    );
  }

  // Pantalla de bloqueo de seguridad si otra persona reservó el tramo mientras el usuario estaba en el proceso
  if (paymentState === "slot_taken") {
    return (
      <div className="space-y-8 text-center py-12 animate-in fade-in duration-300">
        <div className="mx-auto w-24 h-24 rounded-full flex items-center justify-center bg-destructive/10">
          <AlertTriangle className="h-12 w-12 text-destructive" />
        </div>
        <div className="space-y-3 max-w-md mx-auto">
          <h2 className="text-2xl font-serif font-semibold text-foreground">
            Tramo horario ya no disponible
          </h2>
          <p className="text-muted-foreground text-base leading-relaxed">
            Lo sentimos: mientras completabas los pasos de la reserva, este día y tramo horario acaban de ser ocupados y ya no están disponibles.
          </p>
          <p className="text-sm font-medium text-foreground bg-muted/50 p-3 rounded-lg">
            No se te ha realizado ningún cargo. Por favor, vuelve al inicio para consultar otras fechas o tramos libres.
          </p>
        </div>
        <div className="flex justify-center pt-2">
          <Button onClick={onReset} className="h-12 px-8 text-base font-medium shadow-md">
            Volver al calendario y elegir otra fecha
          </Button>
        </div>
      </div>
    );
  }

  if (paymentState === "error") {
    return (
      <div className="space-y-8 text-center py-12">
        <div className="mx-auto w-24 h-24 rounded-full flex items-center justify-center bg-destructive/10">
          <AlertCircle className="h-12 w-12 text-destructive" />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-serif font-semibold text-foreground">
            Error en el pago
          </h2>
          <p className="text-muted-foreground">{errorMessage}</p>
        </div>
        <div className="flex gap-4 justify-center">
          <Button variant="outline" onClick={onBack} className="h-12 px-6">
            Volver atrás
          </Button>
          <Button onClick={() => setPaymentState("selecting")} className="h-12 px-6">
            Intentar de nuevo
          </Button>
        </div>
      </div>
    );
  }

  if (paymentState === "completed") {
    return (
      <div className="space-y-8">
        <div className="text-center space-y-2">
          <h2 className="text-2xl font-serif font-semibold text-foreground">
            ¡Pago verificado!
          </h2>
          <p className="text-muted-foreground">
            Tu pago ha sido verificado correctamente
          </p>
        </div>

        <div className="bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 rounded-xl p-6">
          <div className="flex items-center gap-4">
            <div className="flex items-center justify-center w-10 h-10 rounded-full bg-green-100 dark:bg-green-900">
              <CheckCircle2 className="h-6 w-6 text-green-600 dark:text-green-400" />
            </div>
            <div className="flex-1">
              <h3 className="font-semibold text-green-800 dark:text-green-400">
                Pago confirmado
              </h3>
              <p className="text-sm text-green-700 dark:text-green-300">
                El pago de {totalPrice}€ se ha procesado correctamente.
              </p>
            </div>
          </div>
        </div>

        <Button
          onClick={onNext}
          className="w-full h-14 text-lg font-medium bg-green-600 hover:bg-green-700 text-white border-none shadow-md"
        >
          Confirmar y firmar el contrato (obligatorio)
        </Button>
      </div>
    );
  }

  if (paymentState === "timeout" && (selectedMethod === "card" || selectedMethod === "bizum" || selectedMethod === "transfer")) {
    return (
      <div className="space-y-8">
        <div className="text-center space-y-2">
          <h2 className="text-2xl font-serif font-semibold text-foreground">
            Completa tu pago
          </h2>
          <p className="text-muted-foreground">
            No hemos detectado tu pago automáticamente
          </p>
        </div>

        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-6">
          <div className="flex items-start gap-4">
            <AlertTriangle className="h-6 w-6 text-amber-600 dark:text-amber-500 flex-shrink-0 mt-0.5" />
            <div className="space-y-2">
              <h3 className="font-semibold text-amber-800 dark:text-amber-400">
                Tiempo de espera agotado
              </h3>
              <p className="text-sm text-amber-700 dark:text-amber-300">
                Han pasado 10 minutos y no hemos podido verificar automáticamente tu pago.
                Si ya has completado el pago en la otra pestaña, pulsa el botón de abajo para verificar manualmente.
              </p>
            </div>
          </div>
        </div>

        {errorMessage && (
          <div className="bg-destructive/10 border border-destructive/30 rounded-lg p-4">
            <p className="text-sm text-destructive text-center">{errorMessage}</p>
          </div>
        )}

        <div className="space-y-3">
          {stripeUrl && (
            <Button
              onClick={() => window.location.href = stripeUrl}
              variant="outline"
              className="w-full h-12"
            >
              <ExternalLink className="mr-2 h-4 w-4" />
              Volver a abrir pasarela de pago
            </Button>
          )}

          <Button
            onClick={handleManualCheck}
            disabled={isManualChecking}
            className="w-full h-14 text-lg font-medium"
          >
            {isManualChecking ? (
              <>
                <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                Verificando...
              </>
            ) : (
              <>
                <RefreshCw className="mr-2 h-5 w-5" />
                Ya he pagado, verificar
              </>
            )}
          </Button>

          <Button
            variant="ghost"
            onClick={() => {
              setPaymentState("selecting");
              setSelectedMethod(null);
            }}
            className="w-full h-10 text-sm"
          >
            Elegir otro método de pago
          </Button>
        </div>
      </div>
    );
  }

  if (paymentState === "waiting" && (selectedMethod === "card" || selectedMethod === "bizum" || selectedMethod === "transfer")) {
    return (
      <div className="space-y-8">
        <div className="text-center space-y-2">
          <h2 className="text-2xl font-serif font-semibold text-foreground">
            Completa tu pago
          </h2>
          <p className="text-muted-foreground">
            Se ha abierto la pasarela de pago en una nueva pestaña
          </p>
        </div>

        <div className="bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 rounded-xl p-6">
          <div className="flex items-start gap-4">
            <Loader2 className="h-6 w-6 text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5 animate-spin" />
            <div className="space-y-2">
              <h3 className="font-semibold text-blue-800 dark:text-blue-400">
                Verificando pago automáticamente...
              </h3>
              <p className="text-sm text-blue-700 dark:text-blue-300">
                Completa el pago en la ventana que se ha abierto. Estamos verificando
                automáticamente el estado de tu pago ({attempts}/{MAX_ATTEMPTS}).
              </p>
            </div>
          </div>
        </div>

        {/* ALERTA CRÍTICA: NO CERRAR PESTAÑA */}
        <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl p-6">
           <div className="flex items-start gap-4">
             <AlertTriangle className="h-6 w-6 text-red-600 dark:text-red-500 flex-shrink-0 mt-0.5" />
             <div>
               <h3 className="font-bold text-red-800 dark:text-red-400">
                 ¡ATENCIÓN! No cierres esta pestaña
               </h3>
               <p className="text-sm text-red-700 dark:text-red-300">
                 Cuando termines de pagar en la otra pestaña, <strong>vuelve aquí</strong>. Si cierras esta pantalla antes de que verifiquemos el pago, tu reserva podría quedarse en un estado incompleto.
               </p>
             </div>
           </div>
        </div>

        <div className="bg-card border border-border rounded-xl p-6 text-center space-y-4">
          <p className="text-2xl font-bold text-primary">{totalPrice}€</p>
          {stripeUrl && (
            <Button
              onClick={() => window.location.href = stripeUrl}
              className="w-full h-12"
            >
              <ExternalLink className="mr-2 h-4 w-4" />
              Volver a abrir pasarela de pago
            </Button>
          )}
        </div>

        <Button
          variant="outline"
          onClick={() => {
            setPaymentState("selecting");
            setSelectedMethod(null);
          }}
          className="w-full h-12"
        >
          Elegir otro método de pago
        </Button>
      </div>
    );
  }

  // Estado: Esperando confirmación (Cajero Manual)
  if (paymentState === "waiting" && selectedMethod === "cajero") {
    
    const validarSaldoCajero = async () => {
      setCajeroError("");
      const dni = cajeroDni.trim().toUpperCase();
      
      if (!dni) {
        setCajeroError("El DNI es necesario para consultar su saldo.");
        return;
      }
      
      const regex = /^[0-9]{8}[A-Z]$/;
      if (!regex.test(dni) && !/^[A-Z0-9]{5,15}$/.test(dni)) {
        setCajeroError("El formato es incorrecto. Ej: 12345678X o número de Pasaporte válido.");
        return;
      }

      setPaymentState("processing");

      try {
        // Comprobación en tiempo real del calendario antes de descontar saldo del monedero
        const stillAvailable = await verifySlotStillAvailableForClient(booking);
        if (!stillAvailable) {
          setPaymentState("slot_taken");
          return;
        }

        // --- WEBHOOK DE n8n PARA DESCONTAR SALDO ---
        // Se espera que n8n verifique el saldo, lo reste, y devuelva { "success": true }
        const resp = await fetch("/api/n8n/pagar-cajero", { // Cambiado a NPfusf
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ 
            dni: dni,
            totalPrice: totalPrice,
            email: userEmail,
            room: room?.name,
            roomId: booking.room,
            jornada: jornada?.name,
            date: booking.date ? format(booking.date, "yyyy-MM-dd") : null,
            bookingId: booking.bookingId,
            arrendadorNombre: booking.clientData.arrendadorNombre,
            arrendadorDNI: booking.clientData.arrendadorDni,
            acompananteNombre: booking.clientData.acompananteNombre,
            telefono: booking.clientData.telefono,
            decoracion: booking.extras.decoracion 
              ? (booking.extras.decoracionDetails && (booking.extras.decoracionDetails.iniciales || booking.extras.decoracionDetails.numero)
                  ? `${booking.extras.decoracion} (Inic: ${booking.extras.decoracionDetails.iniciales || '-'}, Num: ${booking.extras.decoracionDetails.numero || '-'})` 
                  : booking.extras.decoracion) 
              : null,
            personasExtra: booking.extras.personasExtra,
            comentarios: booking.comments
          })
        });

        if (!resp.ok) {
          throw new Error("No se pudo contactar con el sistema de saldo.");
        }

        const data = await resp.json();

        if (data.success) {
          // TIENE SALDO Y SE HA DESCONTADO -> LA RESERVA SE CONSIDERA PAGADA
          setPaymentState("completed");
          if (!webhookSentRef.current) {
            webhookSentRef.current = true;
            console.log("Enviando webhook final desde validarSaldoCajero...");
            sendFinalRegistroWebhook(booking, false, "Ingreso en Cajero").catch(e => console.error("Error al enviar webhook:", e));
          }
        } else {
          // NO TIENE SALDO O HUBO UN ERROR EN N8N
          setPaymentState("waiting");
          setCajeroError(data.message || "Saldo insuficiente para completar la reserva.");
        }
      } catch (err) {
        setPaymentState("waiting");
        setCajeroError("Error al contactar con el sistema de saldo. Por favor, asegúrese de que el webhook 'pagar-cajero' está activo.");
      }
    };

    const IBAN_CAIXA = "ES68 2100 7245 8802 0004 8856";

    return (
      <div className="space-y-5 animate-in slide-in-from-right-4 duration-300">
        <div className="text-center space-y-1.5">
          <div className="flex justify-center mb-2">
            <div className="p-3 bg-green-100 dark:bg-green-900/40 rounded-full">
              <Landmark className="h-7 w-7 text-green-600 dark:text-green-400" />
            </div>
          </div>
          <h2 className="text-xl sm:text-2xl font-serif font-semibold text-foreground">
            Instrucciones de Ingreso en Cajero
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground max-w-md mx-auto">
            Si ya tienes saldo validado en tu Monedero Virtual, introduce tu DNI abajo para pagar ahora. Si aún no has ingresado el dinero, sigue estos pasos:
          </p>
        </div>

        {/* Instrucciones completas de ingreso en cajero (BBVA y CaixaBank) con botón de copiar IBAN */}
        <div className="bg-card border border-border rounded-xl p-4 sm:p-5 shadow-sm space-y-3 text-xs sm:text-sm">
          <h3 className="font-semibold text-foreground flex items-center gap-2">
            <Info className="h-4 w-4 text-primary flex-shrink-0" />
            Cómo cargar saldo en tu Monedero Virtual
          </h3>

          <p className="text-muted-foreground">
            <strong>1. Haz el ingreso en efectivo</strong> en un cajero de BBVA o CaixaBank a nombre de <strong>{TITULAR_CUENTA}</strong>:
          </p>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2 bg-muted/50 border border-border rounded-lg px-3 py-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-muted-foreground">BBVA</p>
                <p className="font-mono text-xs sm:text-sm font-semibold text-foreground truncate">{IBAN}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => copyToClipboard(IBAN, "bbva")}
                className="h-8 px-2.5 flex-shrink-0"
              >
                {copied === "bbva" ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>

            <div className="flex items-center justify-between gap-2 bg-muted/50 border border-border rounded-lg px-3 py-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-muted-foreground">CaixaBank</p>
                <p className="font-mono text-xs sm:text-sm font-semibold text-foreground truncate">{IBAN_CAIXA}</p>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => copyToClipboard(IBAN_CAIXA, "caixa")}
                className="h-8 px-2.5 flex-shrink-0"
              >
                {copied === "caixa" ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5" />}
              </Button>
            </div>
          </div>

          <p className="text-muted-foreground">
            <strong>2. Envía foto del resguardo</strong> obligatoriamente al correo <strong>naujaras@proton.me</strong> y por WhatsApp al <strong>677 222 166</strong> para validar tu saldo (puede tardar unas horas).
          </p>
          <p className="text-muted-foreground">
            <strong>3. Paga con tu saldo:</strong> Cuando tu saldo esté validado, introduce tu DNI debajo y pulsa <strong>«Consultar Saldo y Pagar»</strong>.
          </p>
        </div>

        {/* Bloque de validación y pago con saldo del Monedero Virtual */}
        <div className="bg-card border border-border rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between bg-muted/30 px-4 py-3 rounded-lg">
            <span className="text-sm font-medium text-foreground">Total Reserva</span>
            <span className="text-2xl font-bold text-primary">{totalPrice}€</span>
          </div>

          <div className="space-y-2">
            <label className="text-sm font-semibold text-foreground flex items-center gap-2">
              <Wallet className="h-4 w-4 text-green-600" />
              ¿Ya tienes saldo? Consulta y paga aquí
            </label>
            <input 
              type="text"
              value={cajeroDni}
              onChange={(e) => setCajeroDni(e.target.value.toUpperCase())}
              placeholder="Ej: 12345678X"
              className="flex h-12 w-full rounded-md border border-input bg-background px-3 py-2 text-base ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 uppercase"
            />
            <p className="text-xs text-muted-foreground">
              Introduce el DNI o Pasaporte con letras mayúsculas y sin espacios.
            </p>
            
            {cajeroError && (
              <p className="text-sm font-semibold text-destructive mt-3 bg-red-50 dark:bg-red-950 p-3 rounded-md border border-red-200 dark:border-red-900">
                {cajeroError}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <Button
            onClick={validarSaldoCajero}
            disabled={!cajeroDni.trim()}
            className="w-full h-12 text-base font-bold bg-green-600 hover:bg-green-700 text-white shadow-md transition-all"
          >
            <Wallet className="mr-2 h-5 w-5" />
            Consultar Saldo y Pagar
          </Button>

          <Button
            variant="ghost"
            onClick={() => {
              setPaymentState("selecting");
              setSelectedMethod(null);
            }}
            className="w-full h-10"
          >
            ← Elegir otro método de pago
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">

      {/* MODAL DE ADVERTENCIA REDIRECCIÓN STRIPE */}
      {showStripeWarning && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="bg-background rounded-xl shadow-xl max-w-sm w-full p-6 space-y-6 slide-in-from-bottom-4 animate-in duration-300">
            <div className="flex flex-col items-center justify-center text-center space-y-4">
              <div className="p-3 bg-blue-100 dark:bg-blue-900/40 rounded-full">
                <Shield className="h-8 w-8 text-blue-600 dark:text-blue-400" />
              </div>
              <h3 className="text-xl font-bold">Pago Seguro</h3>
              <p className="text-muted-foreground text-sm">
                A continuación se abrirá la pasarela de pago segura de Stripe en una nueva pestaña.
              </p>
              
              <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg p-4 w-full text-left">
                <p className="text-sm font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4" />
                  IMPORTANTE
                </p>
                <p className="text-sm text-amber-700 dark:text-amber-400 mt-1">
                  <strong>NO cierres esta página.</strong> Cuando termines de pagar, debes volver a esta misma pestaña para confirmar tu reserva.
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <Button onClick={executeStripePayment} className="w-full h-12 text-base">
                Entendido, ir a pagar
              </Button>
              <Button variant="ghost" onClick={() => setShowStripeWarning(false)} className="w-full h-10">
                Cancelar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Punto 5: Encabezado compacto + barra Total a pagar en horizontal + 3 métodos visibles juntos sin desplegables ni preferencia */}
      <div className="text-center space-y-1">
        <h2 className="text-xl sm:text-2xl font-serif font-semibold text-foreground leading-tight">
          Método de Pago
        </h2>
        <p className="text-xs sm:text-sm text-muted-foreground">
          Selecciona cómo deseas realizar el pago de tu reserva
        </p>
      </div>

      {/* Total a pagar compacto en una sola línea */}
      <div className="bg-primary text-primary-foreground rounded-xl px-4 py-2.5 flex items-center justify-between shadow-sm">
        <span className="text-sm font-medium opacity-95">Total a pagar</span>
        <span className="text-2xl font-bold tracking-tight">{totalPrice}€</span>
      </div>

      {/* Las 3 opciones de pago visibles a la vez, con idéntica jerarquía y botones azules uniformes */}
      <div className="space-y-3">
        {/* Tarjeta de Crédito o Débito (sin etiqueta Recomendado ni frase extra de pasarela) */}
        <div className="bg-card border border-border rounded-xl p-3.5 space-y-2.5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/60 text-blue-600 dark:text-blue-300 flex-shrink-0">
              <CreditCard className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-semibold text-sm sm:text-base text-foreground leading-tight">
                Tarjeta de Crédito o Débito
              </h3>
              <p className="text-xs text-muted-foreground">Pago inmediato y seguro</p>
            </div>
          </div>
          <Button onClick={() => initiateStripePayment("card")} className="w-full h-10 text-sm font-semibold">
            Pagar {totalPrice}€ con Tarjeta
          </Button>
        </div>

        {/* Bizum */}
        <div className="bg-card border border-border rounded-xl p-3.5 space-y-2.5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/60 text-blue-600 dark:text-blue-300 flex-shrink-0">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-semibold text-sm sm:text-base text-foreground leading-tight">
                Bizum
              </h3>
              <p className="text-xs text-muted-foreground">Pago por pasarela oficial segura</p>
            </div>
          </div>
          <Button onClick={() => initiateStripePayment("bizum")} className="w-full h-10 text-sm font-semibold">
            Pagar {totalPrice}€ con Bizum
          </Button>
        </div>

        {/* Ingreso en Cajero */}
        <div className="bg-card border border-border rounded-xl p-3.5 space-y-2.5 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-blue-100 dark:bg-blue-900/60 text-blue-600 dark:text-blue-300 flex-shrink-0">
              <Landmark className="h-5 w-5" />
            </div>
            <div>
              <h3 className="font-semibold text-sm sm:text-base text-foreground leading-tight">
                Ingreso en Cajero
              </h3>
              <p className="text-xs text-muted-foreground">Pago manual mediante ingreso bancario</p>
            </div>
          </div>
          <Button onClick={() => handleManualMethodSelect("cajero")} className="w-full h-10 text-sm font-semibold">
            Ver instrucciones de ingreso
          </Button>
        </div>
      </div>

      <Button
        variant="outline"
        onClick={onBack}
        className="w-full h-10 text-sm"
      >
        Volver atrás
      </Button>
    </div>
  );
}

