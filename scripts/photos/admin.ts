import { createClient } from "@supabase/supabase-js";

export function requirePhotoEnv(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`Falta ${name}.`);
  return value;
}

export async function openPhotoAdmin() {
  const client = createClient(requirePhotoEnv("NEXT_PUBLIC_SUPABASE_URL"), requirePhotoEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), {
    auth: { persistSession: false },
  });
  try {
    const { error } = await client.auth.signInWithPassword({
      email: requirePhotoEnv("PHOTOS_ADMIN_EMAIL"),
      password: requirePhotoEnv("PHOTOS_ADMIN_PASSWORD"),
    });
    if (error) throw new Error(`No se pudo iniciar sesión como administrador. ${error.message}`);
    const admin = await client.rpc("is_admin");
    if (admin.error || admin.data !== true) throw new Error("La cuenta no tiene acceso a los borradores.");
    return client;
  } catch (error) {
    await client.auth.stopAutoRefresh();
    throw error;
  }
}
