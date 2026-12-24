import { useState, useEffect, useRef } from "react";
import { format, startOfToday } from "date-fns";
import { es } from "date-fns/locale";
import { CalendarIcon, CheckCircle2, Loader2, Clock, Plus, HelpCircle, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import {
  ROOMS,
  RoomId,
  JornadaType,
  JornadaConfig,
  checkAvailability,
  fetchJornadaPrices,
  AvailabilityResult,
  JornadaPrices,
  getRoomById,
  formatTimeSlot,
  BookingSelection
} from "@/lib/bookingConfig";

// URL opcional del vídeo tutorial real que facilite Juan (cuando lo envíe, solo hay que pegar aquí su ruta, ej: "/videos/como-reservar-varios-turnos.mp4")
const MULTI_TURN_VIDEO_URL: string | null = null;

// Etiquetas cortas para las tarjetas compactas móviles (Punto 2), sin modificar los nombres oficiales que viajan a n8n/Stripe/DocuSeal
const ROOM_COMPACT_LABELS: Record<RoomId, { shortTitle: string; shortSub: string }> = {
  atico: { shortTitle: "Ático", shortSub: "Piscina climatizada y jacuzzi XXL" },
  estudio: { shortTitle: "Estudio", shortSub: "Jacuzzi XXL sin piscina" },
  habitacion: { shortTitle: "Habitación", shortSub: "Jacuzzi XXL sin piscina" },
};

interface StepSearchProps {
  selectedRoom: RoomId | null;
  selections: BookingSelection[];
  onRoomChange: (room: RoomId) => void;
  onAddSelection: (date: Date, jornada: JornadaType, price: number) => void;
  onRemoveSelection: (index: number) => void;
  onNext: () => void;
}

export function StepSearch({
  selectedRoom,
  selections,
  onRoomChange,
  onAddSelection,
  onRemoveSelection,
  onNext
}: StepSearchProps) {
  const { toast } = useToast();
  const [currentSearchDate, setCurrentSearchDate] = useState<Date | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [availabilityResult, setAvailabilityResult] = useState<AvailabilityResult | null>(null);
  const [jornadaPrices, setJornadaPrices] = useState<JornadaPrices | null>(null);
  const [showJornadaDialog, setShowJornadaDialog] = useState(false);
  const [currentVideoGallery, setCurrentVideoGallery] = useState<string[]>([]);
  // Estado para el modal de ayuda "¿Cómo reservar varios turnos?" (Punto 6)
  const [showMultiTurnHelp, setShowMultiTurnHelp] = useState(false);
  // Aviso contextual breve cuando el cliente pulsa "+ Añadir otro día o turno"
  const [addingAnotherHint, setAddingAnotherHint] = useState(false);

  // Referencias para desplazamiento automático suave al calendario (Punto 3) y a la selección inmediata (Punto 4)
  const dateSectionRef = useRef<HTMLDivElement>(null);
  const selectionSummaryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    async function checkDateAndPrices() {
      if (selectedRoom && currentSearchDate) {
        setIsChecking(true);
        setAvailabilityResult(null);
        setJornadaPrices(null);

        try {
          // Consultar disponibilidad y precios en paralelo
          const [availabilityData, pricesData] = await Promise.all([
            checkAvailability(currentSearchDate, selectedRoom),
            fetchJornadaPrices(currentSearchDate, selectedRoom)
          ]);

          setAvailabilityResult(availabilityData);
          setJornadaPrices(pricesData);

          console.log('Resultados de disponibilidad:', availabilityData);
          console.log('Precios obtenidos:', pricesData);

          if ((!availabilityData || availabilityData.availableJornadas.length === 0) && !pricesData) {
            toast({
              title: "Error de conexión",
              description: "No hemos podido obtener los datos del servidor. Por favor, inténtalo de nuevo en unos minutos.",
              variant: "destructive"
            });
          }
        } catch (error) {
          console.error('Fallo crítico en búsqueda:', error);
          toast({
            title: "Error de conexión",
            description: "No hemos podido obtener la disponibilidad y tarifas en este momento. Por favor, inténtalo de nuevo más tarde.",
            variant: "destructive"
          });
        } finally {
          setIsChecking(false);
        }
      }
    }
    checkDateAndPrices();
  }, [selectedRoom, currentSearchDate]);

  // Obtener las jornadas del room actual para mostrar en el popup (filtradas por Google Calendar y precio en Excel)
  const currentRoom = selectedRoom ? getRoomById(selectedRoom) : null;
  const availableJornadasConfig: JornadaConfig[] = currentRoom
    ? currentRoom.jornadas.filter(j => {
        const isAvailable = availabilityResult?.availableJornadas.includes(j.id);
        const hasPrice = jornadaPrices && jornadaPrices[j.id] && jornadaPrices[j.id] > 0;

        // Evitar seleccionar exactamente la misma jornada en el mismo día dos veces
        const isAlreadySelected = selections.some(
          s => s.jornada === j.id && currentSearchDate && format(s.date, "yyyy-MM-dd") === format(currentSearchDate, "yyyy-MM-dd")
        );

        return isAvailable && hasPrice && !isAlreadySelected;
      })
    : [];

  const hasAvailableJornadas = availableJornadasConfig.length > 0;
  const canProceed = selections.length > 0;

  // Abrir diálogo automáticamente cuando hay resultados válidos para la fecha seleccionada
  useEffect(() => {
    if (hasAvailableJornadas && currentSearchDate && !isChecking) {
      setShowJornadaDialog(true);
    }
  }, [hasAvailableJornadas, currentSearchDate, isChecking]);

  // Obtener precio de una jornada
  const getJornadaPrice = (jornadaId: JornadaType): number => {
    if (jornadaPrices && jornadaPrices[jornadaId] !== undefined) {
      return jornadaPrices[jornadaId];
    }
    return 0;
  };

  // Punto 3: al tocar una estancia, desplazamos suavemente la pantalla hasta el calendario con el nombre de la estancia visible
  const handleSelectRoom = (roomId: RoomId) => {
    onRoomChange(roomId);
    setCurrentSearchDate(null);
    setAddingAnotherHint(false);
    setTimeout(() => {
      dateSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 90);
  };

  // Punto 4: al elegir jornada, la mostramos al instante en pantalla junto al botón Continuar y "+ Añadir otro día o turno"
  const handleJornadaSelect = (jornadaId: JornadaType) => {
    const price = getJornadaPrice(jornadaId);
    if (currentSearchDate) {
      onAddSelection(currentSearchDate, jornadaId, price);
    }
    setShowJornadaDialog(false);
    setCurrentSearchDate(null);
    setAddingAnotherHint(false);
    // Desplazamos suavemente para asegurar que el cliente vea inmediatamente lo que acaba de añadir
    setTimeout(() => {
      selectionSummaryRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 100);
  };

  // Punto 6: al pulsar "+ Añadir otro día o turno", enfocamos el calendario y mostramos una guía visual clara
  const handleAddAnotherTurn = () => {
    setAddingAnotherHint(true);
    setTimeout(() => {
      dateSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  };

  const totalSelectionsPrice = selections.reduce((sum, s) => sum + (s.price || 0), 0);

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Cabecera compacta móvil (Punto 2) para que las 3 estancias quepan completas en el primer pantallazo */}
      <div className="text-center space-y-1">
        <h2 className="text-xl sm:text-2xl font-serif font-semibold text-foreground leading-tight">
          Elige tu escapada perfecta
        </h2>
        <p className="text-xs sm:text-sm text-muted-foreground">
          Selecciona la estancia y fecha para tu momento especial
        </p>
      </div>

      {/* Selección de Estancia (compacta en móvil: 3 tarjetas visibles a la vez sin hacer scroll) */}
      <div className="space-y-2">
        <label className="text-xs sm:text-sm font-medium text-foreground">Tipo de Estancia</label>
        <div className="grid gap-2.5 sm:grid-cols-3 sm:gap-3">
          {ROOMS.map((room) => {
            const compact = ROOM_COMPACT_LABELS[room.id];
            const isSelected = selectedRoom === room.id;
            return (
              <div
                key={room.id}
                className={cn(
                  "relative px-3.5 py-2.5 sm:p-4 rounded-xl border-2 transition-all duration-200 cursor-pointer",
                  "flex flex-row sm:flex-col items-center justify-between sm:justify-center gap-2 sm:gap-3 sm:min-h-[120px]",
                  "hover:border-primary/50 hover:shadow-md",
                  isSelected
                    ? "border-primary bg-primary/10 shadow-md"
                    : "border-border bg-card"
                )}
                onClick={() => handleSelectRoom(room.id)}
              >
                {isSelected && (
                  <CheckCircle2 className="hidden sm:block absolute top-2 right-2 h-4 w-4 text-primary" />
                )}

                <div className="text-left sm:text-center min-w-0">
                  <div className="flex items-center sm:justify-center gap-1.5">
                    <h3 className={cn(
                      "font-serif font-semibold text-base sm:text-lg leading-tight",
                      isSelected ? "text-primary" : "text-foreground"
                    )}>
                      {compact.shortTitle}
                    </h3>
                    {isSelected && (
                      <CheckCircle2 className="sm:hidden h-4 w-4 text-primary flex-shrink-0" />
                    )}
                  </div>
                  <p className="text-[11px] sm:text-xs text-muted-foreground leading-snug mt-0.5">
                    {compact.shortSub}
                  </p>
                </div>

                <div className="flex gap-1.5 flex-shrink-0 sm:mt-auto">
                  {room.tour3DLink && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2.5 text-[11px] font-semibold bg-blue-100 hover:bg-blue-200 text-blue-900 border-none rounded-full"
                      onClick={(e) => {
                        e.stopPropagation();
                        window.open(room.tour3DLink, '_blank');
                      }}
                    >
                      Visita 3D
                    </Button>
                  )}
                  {room.videoUrls && room.videoUrls.length > 0 && (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2.5 text-[11px] font-semibold bg-rose-100 hover:bg-rose-200 text-rose-900 border-none rounded-full"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCurrentVideoGallery(room.videoUrls || []);
                      }}
                    >
                      {room.videoUrls.length} Vídeos
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Sección de Elección de Fecha (Punto 3: scroll automático al tocar estancia + nombre de estancia visible + calendario directo) */}
      <div ref={dateSectionRef} className="space-y-3 pt-2 scroll-mt-24">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            {currentRoom ? (
              <div className="space-y-1">
                <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary/15 border border-primary/30 text-primary text-xs font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Estancia elegida: {ROOM_COMPACT_LABELS[currentRoom.id].shortTitle}
                </div>
                <h3 className="text-lg font-serif font-semibold text-foreground leading-tight">
                  Elige la fecha
                </h3>
              </div>
            ) : (
              <label className="text-sm font-medium text-foreground">Fecha</label>
            )}
          </div>

          {/* Botón discreto de ayuda para reservar varios turnos/días (Punto 6) */}
          <button
            type="button"
            onClick={() => setShowMultiTurnHelp(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-primary/40 bg-primary/10 text-primary text-xs font-medium hover:bg-primary/20 transition-colors"
          >
            <HelpCircle className="h-3.5 w-3.5" />
            ¿Cómo reservar varios turnos?
          </button>
        </div>

        {/* Vista inmediata de las jornadas ya elegidas (Punto 4): visible justo aquí sin tener que bajar al final */}
        {selections.length > 0 && currentRoom && (
          <div
            ref={selectionSummaryRef}
            className="rounded-xl border-2 border-primary bg-primary/10 p-3.5 space-y-3 shadow-sm scroll-mt-28 animate-in fade-in duration-200"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wide text-primary">
                Tu selección ({selections.length} {selections.length === 1 ? "turno" : "turnos"})
              </span>
              <span className="text-sm font-bold text-primary">
                Subtotal: {totalSelectionsPrice}€
              </span>
            </div>

            <div className="space-y-2">
              {selections.map((selection, index) => {
                const jornadaConfig = currentRoom.jornadas.find(j => j.id === selection.jornada);
                return (
                  <div
                    key={index}
                    className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-background/80 border border-border"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-sm text-foreground leading-tight">
                        {jornadaConfig?.name} · <span className="text-primary">{selection.price}€</span>
                      </p>
                      <p className="text-xs text-muted-foreground capitalize">
                        {format(selection.date, "EEEE, d 'de' MMMM", { locale: es })}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {jornadaConfig && formatTimeSlot(jornadaConfig.timeSlot)}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onRemoveSelection(index)}
                      className="text-destructive hover:text-destructive hover:bg-destructive/10 h-8 px-2 flex-shrink-0"
                      title="Quitar turno"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                );
              })}
            </div>

            {/* Acciones inmediatas en la misma pantalla: Continuar o añadir otro día/turno (Puntos 4 y 6) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <Button
                onClick={onNext}
                className="w-full h-11 text-sm font-bold shadow-sm"
              >
                Continuar con mi reserva →
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleAddAnotherTurn}
                className="w-full h-11 text-sm font-semibold border-primary/50 text-primary hover:bg-primary/10"
              >
                <Plus className="h-4 w-4 mr-1.5" />
                Añadir otro día o turno
              </Button>
            </div>
          </div>
        )}

        {/* Indicador amigable cuando el usuario pulsó "+ Añadir otro día o turno" */}
        {addingAnotherHint && currentRoom && (
          <div className="flex items-center gap-2 p-2.5 rounded-lg bg-primary/15 border border-primary/30 text-xs text-foreground">
            <CalendarIcon className="h-4 w-4 text-primary flex-shrink-0" />
            <span>Toca la siguiente fecha en el calendario para añadir otro turno a tu misma reserva.</span>
          </div>
        )}

        {/* Calendario visible directamente al elegir estancia (como en la maqueta Página 3), o aviso si aún no eligió estancia */}
        {currentRoom ? (
          <div className="rounded-xl border border-border bg-card p-3 flex flex-col items-center">
            <Calendar
              mode="single"
              selected={currentSearchDate || undefined}
              onSelect={(date) => {
                setAddingAnotherHint(false);
                setCurrentSearchDate(date || null);
              }}
              disabled={(date) => date < startOfToday()}
              className="pointer-events-auto mx-auto"
            />
            {!currentSearchDate && (
              <p className="text-xs text-muted-foreground text-center mt-1 pb-1">
                Toca un día en el calendario para ver los turnos libres y sus precios.
              </p>
            )}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-border bg-card/50 p-4 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
            <CalendarIcon className="h-4 w-4 text-primary" />
            <span>Selecciona primero una estancia arriba para abrir el calendario.</span>
          </div>
        )}

        {/* Estado de disponibilidad */}
        {selectedRoom && currentSearchDate && (
          <div className={cn(
            "flex items-center gap-2 p-3 rounded-lg text-sm",
            isChecking && "bg-muted text-muted-foreground",
            hasAvailableJornadas && "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300",
            !isChecking && !hasAvailableJornadas && "bg-destructive/10 text-destructive"
          )}>
            {isChecking && (
              <>
                <Loader2 className="h-4 w-4 animate-spin flex-shrink-0" />
                <span>Verificando disponibilidad y precios en tiempo real...</span>
              </>
            )}

            {!isChecking && hasAvailableJornadas && (
              <button
                type="button"
                onClick={() => setShowJornadaDialog(true)}
                className="flex items-center gap-2 text-left w-full underline-offset-2 hover:underline"
              >
                <CheckCircle2 className="h-4 w-4 flex-shrink-0" />
                <span>
                  {availableJornadasConfig.length} {availableJornadasConfig.length === 1 ? "turno disponible" : "turnos disponibles"} — pulsa aquí para elegir.
                </span>
              </button>
            )}

            {!isChecking && !hasAvailableJornadas && availabilityResult && (
              <span>No hay turnos disponibles para esa fecha en esta estancia. Prueba con otro día u otra estancia.</span>
            )}

            {!isChecking && !hasAvailableJornadas && !availabilityResult && (
              <span>Error de conexión con el sistema de reservas. Recarga la página o inténtalo más tarde.</span>
            )}
          </div>
        )}
      </div>

      {/* Botón Continuar inferior (si aún no ha elegido turno se mantiene visible pero desactivado) */}
      {selections.length === 0 && (
        <Button
          onClick={onNext}
          disabled={!canProceed}
          className="w-full h-12 text-base font-medium"
          size="lg"
        >
          Continuar
        </Button>
      )}

      {/* Aviso Cajero */}
      <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 text-xs sm:text-sm text-amber-900 flex flex-col gap-2 shadow-sm">
        <p>
          <strong>Atención:</strong> Si vas a pagar mediante <strong>ingreso en cajero</strong>, necesitas tener el saldo previamente cargado en tu monedero virtual.
        </p>
        <a
          href="https://www.naujaras.com/#screen-cajero"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center justify-center max-w-max px-3.5 py-1.5 mt-0.5 bg-amber-200 border border-amber-400 rounded-md font-bold text-amber-950 hover:bg-amber-300 transition-colors shadow-sm text-xs"
        >
          Pago en cajero / Consultar saldo
        </a>
      </div>

      {/* Diálogo de selección de jornada */}
      <Dialog open={showJornadaDialog} onOpenChange={setShowJornadaDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Selecciona tu jornada</DialogTitle>
            <DialogDescription>
              {currentRoom?.name} - {currentSearchDate && format(currentSearchDate, "EEEE, d 'de' MMMM", { locale: es })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-3">
            {availableJornadasConfig.map((jornada) => {
              const price = getJornadaPrice(jornada.id);
              return (
                <button
                  key={jornada.id}
                  onClick={() => handleJornadaSelect(jornada.id)}
                  className={cn(
                    "flex items-center justify-between p-3.5 rounded-lg border-2 transition-all text-left",
                    "hover:border-primary border-border bg-card shadow-sm hover:shadow"
                  )}
                >
                  <div className="flex items-center gap-3">
                    <Clock className="h-5 w-5 text-primary flex-shrink-0" />
                    <div>
                      <p className="font-medium text-sm sm:text-base">{jornada.name}</p>
                      <p className="text-xs sm:text-sm text-muted-foreground">
                        {formatTimeSlot(jornada.timeSlot)}
                      </p>
                    </div>
                  </div>
                  <div className="text-right pl-2">
                    <p className="font-bold text-base text-primary">{price}€</p>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowJornadaDialog(false)}>
              Volver
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Diálogo de ayuda: "¿Cómo reservar varios turnos o días?" (Punto 6 + listo para enlazar vídeo de Juan) */}
      <Dialog open={showMultiTurnHelp} onOpenChange={setShowMultiTurnHelp}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>¿Cómo reservar varios días o turnos?</DialogTitle>
            <DialogDescription>
              Puedes combinar dos o más días seguidos (o varios turnos) dentro de una misma reserva:
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-sm">
            {MULTI_TURN_VIDEO_URL && (
              <div className="rounded-lg overflow-hidden bg-black border border-border">
                <video src={MULTI_TURN_VIDEO_URL} controls playsInline className="w-full max-h-[45vh] object-contain" />
              </div>
            )}

            <ol className="space-y-2.5 list-none">
              <li className="flex gap-2.5 items-start">
                <span className="flex-shrink-0 w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center">1</span>
                <span>Elige tu estancia arriba (<strong>Ático</strong>, <strong>Estudio</strong> o <strong>Habitación</strong>).</span>
              </li>
              <li className="flex gap-2.5 items-start">
                <span className="flex-shrink-0 w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center">2</span>
                <span>Toca el <strong>primer día</strong> en el calendario y selecciona el turno que quieras (Día, Noche o Día Entero).</span>
              </li>
              <li className="flex gap-2.5 items-start">
                <span className="flex-shrink-0 w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center">3</span>
                <span>Pulsa <strong>«+ Añadir otro día o turno»</strong> y toca el siguiente día en el calendario para sumarlo al mismo pedido.</span>
              </li>
              <li className="flex gap-2.5 items-start">
                <span className="flex-shrink-0 w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs font-bold flex items-center justify-center">4</span>
                <span>Cuando tengas todos tus días añadidos, pulsa <strong>«Continuar con mi reserva»</strong>.</span>
              </li>
            </ol>
          </div>

          <div className="flex justify-end">
            <Button onClick={() => setShowMultiTurnHelp(false)} className="w-full sm:w-auto">
              Entendido
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Galería de vídeos de la estancia */}
      <Dialog open={currentVideoGallery.length > 0} onOpenChange={(open) => !open && setCurrentVideoGallery([])}>
        <DialogContent className="sm:max-w-2xl bg-black border-none p-1 overflow-hidden">
          <div className="relative w-full h-[60vh] sm:h-[80vh] flex overflow-x-auto snap-x snap-mandatory rounded-lg">
            {currentVideoGallery.map((videoUrl, idx) => (
              <div key={idx} className="w-full flex-shrink-0 snap-center flex items-center justify-center bg-black relative">
                <video
                  src={videoUrl}
                  controls
                  className="w-full h-full object-contain"
                  preload="metadata"
                />
              </div>
            ))}
          </div>
          {currentVideoGallery.length > 1 && (
            <p className="text-center text-zinc-400 text-sm mt-2 pb-2">
              Desliza para ver más vídeos ({currentVideoGallery.length})
            </p>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
