alter table public.users add column if not exists avatar_image text
  check (avatar_image is null or (
    char_length(avatar_image) <= 90000 and (
      avatar_image in ('mascot:waving','mascot:pointing','mascot:parcel','mascot:guard',
                       'mascot:celebrate','mascot:peek','mascot:courier')
      or avatar_image ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$'
    )));
