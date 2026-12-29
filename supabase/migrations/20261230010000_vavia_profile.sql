alter table public.users add column if not exists avatar_color text
  check (avatar_color is null or avatar_color in
    ('#f04e23','#d97706','#15803d','#0f766e','#2563eb','#7c3aed','#db2777','#292524'));
