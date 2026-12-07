begin;

-- Las altas comparten las políticas, auditoría y publicación Realtime de las posiciones.
alter table public.vocatus_pump_positions
  add column nombre text,
  add column sector text,
  add column y double precision,
  add constraint pump_positions_alta_check check (
    case when key like 'alta:%' then
      key ~ '^alta:B[1-9][0-9]{0,3}$'
      and nombre is not null and char_length(btrim(nombre)) between 1 and 100
      and sector is not null and sector in (
        'tanques','torre','fermentacion','semilleros','almacenamiento',
        'cuatro','agua','calderas','millo','edificios'
      )
      and y is not null and abs(y) <= 5000
    else nombre is null and sector is null and y is null
    end
  );

commit;
