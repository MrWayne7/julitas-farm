# Julitas Farm

- `public/index.html`: página para clientes.
- `public/admin.html`: panel "Mi Granja" (contraseña en el secreto ADMIN_PASSWORD).
- `functions/api/[[path]].js`: API en Cloudflare Pages Functions con base de datos D1.
- `sensores/esp32_galpon.ino`: código del sensor de temperatura y humedad.

Primera vez: `bash setup.sh`. Después, para publicar cambios: `bash deploy.sh "mensaje"`.
