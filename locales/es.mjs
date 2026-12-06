// Spanish (neutral Latin American, “tú”) text for the build at
// editorfotos.deltalab.online. The source stays in English: `scripts/localize.mjs`
// replaces each English string below in the built copy of the file it's listed
// under. Each pair's English side must still be in that file (tests/locales.test.js
// checks), so editing an English string in the source means updating it here too.
//
// The English side includes enough context (quotes, tags, attribute names) to
// match only the visible text, never code. Desktop-only text (Save back, Photos
// library) isn't shown on the web and isn't listed.

const BR = '\n              '; // line break + indent inside index.html's hints

export default {
  'index.html': [
    ['<html lang="en">', '<html lang="es">'],
    ['<title>Photo Editor</title>', '<title>Editor de Fotos</title>'],
    // Separate Cloudflare Web Analytics site, so the Spanish edition is reported on its own.
    ['"token": "dd2dafc724474e46bc6fccfe1b41b0d7"', '"token": "700373823da842c6bd6f3eba1ae427ea"'],
    ['content="Photo Editor"', 'content="Editor de Fotos"'],
    [
      'Blur backgrounds, crop and colour-grade photos. Everything happens on your device; photos are never uploaded.',
      'Desenfoca fondos, recorta y ajusta el color de tus fotos. Todo ocurre en tu dispositivo: las fotos nunca se suben a un servidor externo.',
    ],
    ['>Drop a photo here<', '>Arrastra una foto aquí<'],
    ['>or<', '>o<'],
    ['>Choose a Photo…<', '>Elegir una foto…<'],
    ['>Photos are edited on this device and never uploaded.<', '>Las fotos se editan en este dispositivo y nunca se suben a un servidor externo.<'],
    ['title="Zoom out (⌘−)" aria-label="Zoom out"', 'title="Alejar (⌘−)" aria-label="Alejar"'],
    ['title="Zoom in (⌘+)" aria-label="Zoom in"', 'title="Acercar (⌘+)" aria-label="Acercar"'],
    ['>Working…<', '>Procesando…<'],
    ['<h1>Photo Editor</h1>', '<h1>Editor de Fotos</h1>'],
    ['title="Open Image">Open…<', 'title="Abrir imagen">Abrir…<'],
    ['aria-label="Sections"', 'aria-label="Secciones"'],
    ['<span>Crop</span>', '<span>Recortar</span>'],
    ['<span>Blur</span>', '<span>Desenfoque</span>'],
    ['<span>Subject</span>', '<span>Sujeto</span>'],
    ['<span>Adjust</span>', '<span>Ajustes</span>'],
    ['aria-label="Hide controls"', 'aria-label="Ocultar controles"'],

    // Crop & Rotate
    ['<h2>Crop &amp; Rotate</h2>', '<h2>Recortar y girar</h2>'],
    ['title="Crop (C)">Crop<', 'title="Recortar (C)">Recortar<'],
    ['title="Cancel cropping (Esc)">Cancel<', 'title="Cancelar el recorte (Esc)">Cancelar<'],
    ['aria-label="Aspect ratio"', 'aria-label="Proporción"'],
    ['>Free<', '>Libre<'],
    ['>Square<', '>Cuadrado<'],
    [
      'title="Swap portrait and landscape" aria-label="Swap portrait and landscape"',
      'title="Cambiar entre vertical y horizontal" aria-label="Cambiar entre vertical y horizontal"',
    ],
    [
      'Crop shows the whole photo: drag the corners or edges, or inside to move. <kbd>Return</kbd> or a double-click inside finishes, <kbd>Esc</kbd> cancels.',
      'Al recortar se ve la foto entera: arrastra las esquinas o los bordes, o el interior para moverlo. <kbd>Return</kbd> o un doble clic adentro termina, <kbd>Esc</kbd> cancela.',
    ],
    [
      'Tap the photo to crop it: drag the corners or edges, or inside to move. Double-tap inside to finish. Pinch to zoom.',
      'Toca la foto para recortarla: arrastra las esquinas o los bordes, o el interior para moverlo. Toca dos veces adentro para terminar. Pellizca para hacer zoom.',
    ],
    [
      'title="Double-click to reset (double-tap on a phone)">Straighten ',
      'title="Doble clic para restablecer (doble toque en un teléfono)">Enderezar ',
    ],
    ['title="Rotate left (⌘[)" aria-label="Rotate left"', 'title="Girar a la izquierda (⌘[)" aria-label="Girar a la izquierda"'],
    ['title="Rotate right (⌘])" aria-label="Rotate right"', 'title="Girar a la derecha (⌘])" aria-label="Girar a la derecha"'],
    ['title="Flip horizontal" aria-label="Flip horizontal"', 'title="Voltear horizontalmente" aria-label="Voltear horizontalmente"'],
    ['title="Flip vertical" aria-label="Flip vertical"', 'title="Voltear verticalmente" aria-label="Voltear verticalmente"'],
    ['id="geometry-reset" class="btn" type="button" disabled>Reset<', 'id="geometry-reset" class="btn" type="button" disabled>Restaurar<'],

    // Blur
    ['<h2>Blur</h2>', '<h2>Desenfoque</h2>'],
    ['aria-label="Blur preset"', 'aria-label="Preajuste de desenfoque"'],
    ['title="Save the current settings as a preset">Save…<', 'title="Guardar los valores actuales como preajuste">Guardar…<'],
    ['title="Delete this preset" aria-label="Delete this preset"', 'title="Eliminar este preajuste" aria-label="Eliminar este preajuste"'],
    ['placeholder="Preset name" aria-label="Preset name"', 'placeholder="Nombre del preajuste" aria-label="Nombre del preajuste"'],
    ['type="submit">Save<', 'type="submit">Guardar<'],
    ['preset-name-cancel" type="button">Cancel<', 'preset-name-cancel" type="button">Cancelar<'],
    ['title="Blur what is behind the subject."', 'title="Desenfoca lo que está detrás del sujeto."'],
    ['Blur background', 'Desenfocar fondo'],
    ['>Strength <output', '>Intensidad <output'],
    [
      'title="Blur what is in front of the subject, such as a table. Uses on-device depth estimation."',
      'title="Desenfoca lo que está delante del sujeto, como una mesa. Usa la estimación de profundidad en el dispositivo."',
    ],
    ['Blur foreground', 'Desenfocar primer plano'],
    ['>Edge softness <output', '>Suavidad del borde <output'],
    [
      'title="How quickly blur increases with distance from the subject. Higher: objects only a little behind or in front of the subject blur sooner."',
      'title="Qué tan rápido aumenta el desenfoque con la distancia al sujeto. Más alto: los objetos apenas detrás o delante del sujeto se desenfocan antes."',
    ],
    ['>Blur falloff <output', '>Progresión <output'],
    [
      'title="Blue: behind the subject. Orange: in front. Stronger colour: more blur."',
      'title="Azul: detrás del sujeto. Naranja: delante. Color más intenso: más desenfoque."',
    ],
    ['Show blur map', 'Mostrar mapa de desenfoque'],
    ['>Bokeh shape<', '>Forma del bokeh<'],
    ['aria-label="Bokeh shape"', 'aria-label="Forma del bokeh"'],
    ['>Circle<', '>Círculo<'],
    ['>Hexagon<', '>Hexágono<'],
    ['>Bokeh highlights <output', '>Brillos del bokeh <output'],

    // Subject
    ['<h2>Subject</h2>', '<h2>Sujeto</h2>'],
    ['>Open a photo to get started.<', '>Abre una foto para empezar.<'],
    ['aria-label="Tool"', 'aria-label="Herramienta"'],
    ['title="Select (V)">Select<', 'title="Seleccionar (V)">Seleccionar<'],
    ['title="Brush (B)">Brush<', 'title="Pincel (B)">Pincel<'],
    ['aria-label="Selection mode"', 'aria-label="Modo de selección"'],
    ['>New<', '>Nueva<'],
    ['id="pick-add" type="button" role="radio" aria-checked="false">Add<', 'id="pick-add" type="button" role="radio" aria-checked="false">Agregar<'],
    ['>Remove<', '>Quitar<'],
    [
      `Click the photo to select a subject.<br />${BR}<kbd>Shift</kbd>-click adds, <kbd>⌥</kbd>-click removes.`,
      `Haz clic en la foto para seleccionar un sujeto.<br />${BR}<kbd>Shift</kbd>-clic agrega, <kbd>⌥</kbd>-clic quita.`,
    ],
    [
      'Tap the photo to select a subject. Pinch to zoom in for detail.',
      'Toca la foto para seleccionar un sujeto. Pellizca para acercarte y ver los detalles.',
    ],
    ['aria-label="Brush mode"', 'aria-label="Modo del pincel"'],
    ['id="brush-add" class="active" type="button" role="radio" aria-checked="true">Add<', 'id="brush-add" class="active" type="button" role="radio" aria-checked="true">Agregar<'],
    ['>Erase<', '>Borrar<'],
    ['>Brush size <output', '>Tamaño del pincel <output'],
    ['aria-label="Brush tools"', 'aria-label="Herramientas del pincel"'],
    ['Add to subject', 'Agregar al sujeto'],
    ['Erase from subject', 'Borrar del sujeto'],
    ['aria-label="Brush size"', 'aria-label="Tamaño del pincel"'],
    [
      `Add keeps areas sharp; Erase lets them blur (with Blur foreground too, it${BR}forces blur).`,
      'Agregar mantiene nítidas las zonas; Borrar deja que se desenfoquen (con Desenfocar primer plano, fuerza el desenfoque).',
    ],
    [
      ` Hold <kbd>⌥</kbd> to erase, <kbd>X</kbd> switches mode,${BR}<kbd>[</kbd> <kbd>]</kbd> change size.`,
      ' Mantén <kbd>⌥</kbd> para borrar, <kbd>X</kbd> cambia de modo, <kbd>[</kbd> <kbd>]</kbd> cambian el tamaño.',
    ],
    [
      ' Drag with two fingers to move the photo while painting; spread or pinch them to zoom.',
      ' Arrastra con dos dedos para mover la foto mientras pintas; sepáralos o júntalos para hacer zoom.',
    ],
    ['>Auto-detect<', '>Detectar<'],
    ['title="Undo (⌘Z)">Undo<', 'title="Deshacer (⌘Z)">Deshacer<'],
    ['Highlight subject', 'Resaltar sujeto'],
    ['aria-label="Background blur"', 'aria-label="Desenfoque del fondo"'],
    ['aria-label="Foreground blur"', 'aria-label="Desenfoque del primer plano"'],
    ['Background blur strength', 'Intensidad del desenfoque del fondo'],
    ['Foreground blur strength', 'Intensidad del desenfoque del primer plano'],
    ['Hold to see the original', 'Mantén presionado para ver el original'],

    // Auto Color
    ['<h2>Auto Color</h2>', '<h2>Color automático</h2>'],
    ['Auto exposure', 'Exposición automática'],
    ['Auto white balance', 'Balance de blancos automático'],
    ['aria-label="Film look"', 'aria-label="Estilo de película"'],
    ['>No film look applied.<', '>Sin estilo de película.<'],
    ['>Look strength <output', '>Intensidad del estilo <output'],
    ['>Grain <output', '>Grano <output'],

    // Manual Color
    ['<h2>Manual Color</h2>', '<h2>Color manual</h2>'],
    [
      'Adjusts on top of Auto Color and the film look. <span class="fine-only">Double-click</span><span class="coarse-only">Double-tap</span> a name to reset it.',
      'Se aplica sobre el color automático y el estilo de película. <span class="fine-only">Haz doble clic en</span><span class="coarse-only">Toca dos veces</span> un nombre para restablecerlo.',
    ],
    ['aria-label="Manual Color preset"', 'aria-label="Preajuste de color manual"'],
    ['>Reset Manual Color<', '>Restablecer color manual<'],

    // Top bar and footer
    ['title="Undo" aria-label="Undo"', 'title="Deshacer" aria-label="Deshacer"'],
    [
      'title="Hold (or hold Space) to see the original" aria-label="Hold to compare with the original"',
      'title="Mantén presionado (o mantén Espacio) para ver el original" aria-label="Mantén presionado para comparar con el original"',
    ],
    ['<span>Hold to compare</span>', '<span>Mantén para comparar</span>'],
    ['title="Export to a new file">Export…<', 'title="Exportar a un archivo nuevo">Exportar…<'],

    // Unsupported browser and install hint
    ['<h1>Photo Editor needs iOS 26 or later</h1>', '<h1>Editor de Fotos necesita iOS 26 o posterior</h1>'],
    [
      '<p>This browser is missing features the editor relies on (WebGPU and WebGL 2).</p>',
      '<p>A este navegador le faltan funciones que el editor necesita (WebGPU y WebGL 2).</p>',
    ],
    [
      '<p>On iPhone, update in <strong>Settings → General → Software Update</strong>. On a computer, use a current version of Chrome, or Safari 26 or later.</p>',
      '<p>En el iPhone, actualiza en <strong>Configuración → General → Actualización de software</strong>. En una computadora, usa una versión actual de Chrome, o Safari 26 o posterior.</p>',
    ],
    [
      '<p>Add Photo Editor to your Home Screen to use it offline and keep your presets: tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</p>',
      '<p>Agrega Editor de Fotos a tu pantalla de inicio para usarlo sin conexión y conservar tus preajustes: toca <strong>Compartir</strong> y luego <strong>Agregar a inicio</strong>.</p>',
    ],
    ['aria-label="Dismiss"', 'aria-label="Cerrar"'],
  ],

  'manifest.webmanifest': [
    ['"name": "Photo Editor"', '"name": "Editor de Fotos"'],
    ['"short_name": "Photo Editor"', '"short_name": "Editor de Fotos"'],
    [
      '"Blur backgrounds, crop and colour-grade photos, entirely on your device."',
      '"Desenfoca fondos, recorta y ajusta el color de tus fotos, todo en tu dispositivo.",\n  "lang": "es"',
    ],
  ],

  'src/renderer.js': [
    ["'Tap' : 'Click'", "'Toca' : 'Haz clic en'"],
    ["'tap' : 'click'", "'toca' : 'haz clic en'"],
    [
      "'Turn on Blur background or Blur foreground to select a subject.'",
      "'Activa Desenfocar fondo o Desenfocar primer plano para seleccionar un sujeto.'",
    ],
    [
      '`Last time, the browser closed Photo Editor during “${step.replace(/…$/, \'\')}”, most likely because it ran out of memory.`',
      '`La última vez, el navegador cerró Editor de Fotos durante “${step.replace(/…$/, \'\')}”, probablemente porque se quedó sin memoria.`',
    ],
    ['`Couldn\'t read "${name}" as an image.`', '`No se pudo leer “${name}” como imagen.`'],
    [
      '`Couldn’t open “${name}”: this browser can’t read it as an image.`',
      '`No se pudo abrir “${name}”: este navegador no puede leerlo como imagen.`',
    ],
    ['`Couldn’t open “', '`No se pudo abrir “'],
    ['`${name} — Photo Editor`', '`${name} — Editor de Fotos`'],

    // Depth
    ["'Starting depth estimation…'", "'Iniciando la estimación de profundidad…'"],
    ["'Loading the depth model…'", "'Cargando el modelo de profundidad…'"],
    ["'Preparing the depth model…'", "'Preparando el modelo de profundidad…'"],
    ["'Estimating depth…'", "'Estimando la profundidad…'"],
    ["'Reading the depth map…'", "'Leyendo el mapa de profundidad…'"],
    [
      "'Depth estimation is off: it ran out of memory on this device. Blurring the background by the subject outline.'",
      "'La estimación de profundidad está desactivada: se quedó sin memoria en este dispositivo. El fondo se desenfoca según el contorno del sujeto.'",
    ],
    ["label: 'Try Again'", "label: 'Reintentar'"],
    [
      '`Couldn’t estimate depth: ${err.message}. Blurring the background only.`',
      '`No se pudo estimar la profundidad: ${err.message}. Solo se desenfoca el fondo.`',
    ],

    // Subject
    ["'Detecting subject…'", "'Detectando el sujeto…'"],
    ['`Subject detected. ${CLICK} the photo to adjust.`', '`Sujeto detectado. ${CLICK} la foto para ajustarlo.`'],
    [
      '`No clear subject found — ${click} on the subject to select it.`',
      '`No se encontró un sujeto claro: ${click} el sujeto para seleccionarlo.`',
    ],
    ['`Detection failed: ', '`Falló la detección: '],
    ["'Selecting…'", "'Seleccionando…'"],
    [
      "{ replace: 'Selected', add: 'Added to', subtract: 'Removed from' }",
      "{ replace: 'Sujeto seleccionado', add: 'Agregado al sujeto', subtract: 'Quitado del sujeto' }",
    ],
    ['`${verb} subject. Use Add or Remove to refine it.`', '`${verb}. Usa Agregar o Quitar para afinarlo.`'],
    ['`${verb} subject. Shift-click to add more, ⌥-click to remove.`', '`${verb}. Shift-clic para agregar más, ⌥-clic para quitar.`'],
    ['`Selection failed: ', '`Falló la selección: '],
    ["'Undid last change.'", "'Se deshizo el último cambio.'"],
    ["'Erased from subject.' : 'Painted onto subject.'", "'Borrado del sujeto.' : 'Pintado en el sujeto.'"],
    ['`${CLICK} the photo to adjust the subject.`', '`${CLICK} la foto para ajustar el sujeto.`'],
    [
      '`No subject selected — ${click} on the subject to select it.`',
      '`No hay ningún sujeto seleccionado: ${click} el sujeto para seleccionarlo.`',
    ],

    // Zoom
    ["'Zoom to fit (⌘0)' : 'Actual size (⌘1)'", "'Ajustar a la pantalla (⌘0)' : 'Tamaño real (⌘1)'"],

    // Manual Color sliders
    ["{ group: 'Light' }", "{ group: 'Luz' }"],
    ["label: 'Exposure'", "label: 'Exposición'"],
    ["{ group: 'White balance' }", "{ group: 'Balance de blancos' }"],
    ["label: 'Temperature'", "label: 'Temperatura'"],
    ["label: 'Tint'", "label: 'Matiz'"],
    ["{ group: 'Tone' }", "{ group: 'Tono' }"],
    ["label: 'Contrast'", "label: 'Contraste'"],
    ["label: 'Highlights'", "label: 'Altas luces'"],
    ["label: 'Shadows'", "label: 'Sombras'"],
    ["label: 'Blacks'", "label: 'Negros'"],
    ["{ group: 'Presence' }", "{ group: 'Presencia' }"],
    ["label: 'Clarity'", "label: 'Claridad'"],
    ["label: 'Vibrance'", "label: 'Intensidad'"],
    ["label: 'Saturation'", "label: 'Saturación'"],
    ["'Double-tap to reset' : 'Double-click to reset'", "'Toca dos veces para restablecer' : 'Doble clic para restablecer'"],

    // Presets
    ["'Custom' : 'No presets yet'", "'Personalizado' : 'Sin preajustes'"],
    ['`Saved preset “${name}”.`', '`Preajuste “${name}” guardado.`'],
    ['`Couldn’t save the preset: ', '`No se pudo guardar el preajuste: '],
    ['`Deleted preset “${name}”.`', '`Preajuste “${name}” eliminado.`'],

    // Auto Color and film looks
    ["'Auto: no changes needed.' : 'Exposure looks good.'", "'Auto: no hace falta ningún cambio.' : 'La exposición está bien.'"],
    ['`${text} White balance kept as shot, like film.`', '`${text} Balance de blancos tal como se tomó, como en película.`'],
    ["name: 'None', description: 'No film look applied.'", "name: 'Ninguno', description: 'Sin estilo de película.'"],
    ["look.description : 'No film look applied.'", "look.description : 'Sin estilo de película.'"],

    // Crop
    ["'Done' : 'Crop'", "'Listo' : 'Recortar'"],
    ["'Finish cropping (Return)' : 'Crop (C)'", "'Terminar el recorte (Return)' : 'Recortar (C)'"],

    // Export
    [
      '` It was reduced to ${w} × ${h} from ${ow} × ${oh}, the largest this browser can edit.`',
      '` Se redujo a ${w} × ${h} desde ${ow} × ${oh}, el tamaño máximo que este navegador puede editar.`',
    ],
    ['`${base}-blurred.jpg`', '`${base}-editada.jpg`'],
    ["'Preparing…'", "'Preparando…'"],
    ['`Export failed: ', '`Falló la exportación: '],
    ['`Downloaded ${file.name}.${note}`', '`Se descargó ${file.name}.${note}`'],
    ['`Shared.${note}`', '`Compartida.${note}`'],
    ["'Your photo is ready.'", "'Tu foto está lista.'"],
    ["label: 'Share'", "label: 'Compartir'"],
    ['`Couldn’t share: ', '`No se pudo compartir: '],

    // Phone layout
    ["'Show controls' : 'Hide controls'", "'Mostrar controles' : 'Ocultar controles'"],
    [
      "'Tip: drag with two fingers to move the photo while painting. Spread or pinch them to zoom.'",
      "'Consejo: arrastra con dos dedos para mover la foto mientras pintas. Sepáralos o júntalos para hacer zoom.'",
    ],

    // Platform labels
    ["els.export.textContent = 'Share';", "els.export.textContent = 'Compartir';"],
    [
      "'Share or save the edited photo (Save Image adds it to Photos)'",
      "'Comparte o guarda la foto editada (Guardar imagen la agrega a Fotos)'",
    ],
    ["els.export.textContent = 'Download';", "els.export.textContent = 'Descargar';"],
    ["'Download the edited photo as a JPEG (⌘S)'", "'Descarga la foto editada como JPEG (⌘S)'"],
    ["'Open Image (⌘O)'", "'Abrir imagen (⌘O)'"],
    ["'Zoom in (⌘+)'", "'Acercar (⌘+)'"],
    ["'Zoom out (⌘−)'", "'Alejar (⌘−)'"],
  ],

  'src/platform/web-presets.js': [
    ["label: 'Blur'", "label: 'Desenfoque'"],
    ["label: 'Manual Color'", "label: 'Color manual'"],
    ["'A preset needs a name.'", "'El preajuste necesita un nombre.'"],
    [
      '`Replace the preset “${existing.name}”? It will be updated with the current ${label} settings.`',
      '`¿Reemplazar el preajuste “${existing.name}”? Se actualizará con los valores actuales de ${label}.`',
    ],
    ['`Delete the preset “${preset.name}”?`', '`¿Eliminar el preajuste “${preset.name}”?`'],
  ],

  'src/lib/presets.js': [["'A preset needs a name.'", "'El preajuste necesita un nombre.'"]],

  'src/platform/web.js': [["'The depth worker failed to start'", "'No se pudo iniciar la estimación de profundidad'"]],

  'src/workers/depth-worker.js': [
    ["'WebGPU isn’t available in this browser'", "'WebGPU no está disponible en este navegador'"],
    ["'No WebGPU adapter is available'", "'No hay ningún adaptador WebGPU disponible'"],
    ["'This GPU doesn’t support 16-bit floats in WebGPU'", "'Esta GPU no admite números de 16 bits en WebGPU'"],
    ["'This browser can’t create float16 tensors'", "'Este navegador no puede crear tensores float16'"],
  ],

  'src/lib/film.js': [
    ["(b > 0 ? 'warm' : 'cool') : a > 0 ? 'magenta' : 'green'", "(b > 0 ? 'cálida' : 'fría') : a > 0 ? 'magenta' : 'verde'"],
    ['`reduced ${dir} cast`', '`dominante ${dir} reducida`'],
  ],

  'src/lib/looks.js': [
    ["name: 'Portrait Neg'", "name: 'Negativo Retrato'"],
    [
      "'Soft contrast, warm natural skin, pastel greens. Modeled on professional portrait colour negative (ISO 160–400).'",
      "'Contraste suave, piel cálida y natural, verdes pastel. Inspirado en el negativo color profesional para retrato (ISO 160–400).'",
    ],
    ["name: 'Classic Neg'", "name: 'Negativo Clásico'"],
    [
      "'Crisp midtones, teal-leaning greens, cool shadows and warm highlights. Modeled on consumer colour negative printed on paper.'",
      "'Medios tonos nítidos, verdes con tendencia al turquesa, sombras frías y luces cálidas. Inspirado en el negativo color de consumo impreso en papel.'",
    ],
    ["name: 'Muted Chrome'", "name: 'Cromo Sobrio'"],
    [
      "'Restrained colour, deep shadows, dense reds and teal-ish blues. Modeled on documentary slide film.'",
      "'Color contenido, sombras profundas, rojos densos y azules turquesa. Inspirado en la diapositiva documental.'",
    ],
    ["name: 'Vivid Slide'", "name: 'Diapositiva Viva'"],
    [
      "'Rich but controlled saturation, deep blues and greens, clean blacks. Modeled on fine-grain colour reversal (slide) film.'",
      "'Saturación rica pero controlada, azules y verdes profundos, negros limpios. Inspirado en la película de diapositivas de grano fino.'",
    ],
    ["name: 'Golden'", "name: 'Dorado'"],
    [
      "'Warm, sunny colour with golden yellows and softly lifted shadows. Modeled on ISO 200 consumer colour negative.'",
      "'Color cálido y soleado, con amarillos dorados y sombras suavemente aclaradas. Inspirado en el negativo color de consumo ISO 200.'",
    ],
    ["name: 'Soft Cinema'", "name: 'Cine Suave'"],
    [
      "'Low contrast and low saturation with teal shadows, made for grading latitude. Modeled on motion-picture negative.'",
      "'Bajo contraste y baja saturación con sombras turquesa, pensado para dar margen al etalonaje. Inspirado en el negativo de cine.'",
    ],
    [
      "'Classic black and white with deep blacks and visible grain. Modeled on ISO 400 panchromatic black-and-white film.'",
      "'Blanco y negro clásico con negros profundos y grano visible. Inspirado en la película pancromática en blanco y negro ISO 400.'",
    ],
  ],
};
