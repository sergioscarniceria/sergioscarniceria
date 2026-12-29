// Dibujos de los cortes que pesa la báscula del inicio (SVG hecho a mano, no viene de ningún dato externo).
export const CORTES_SVG = `<svg viewBox="0 0 300 170" class="ver" data-corte="ribeye">
            <defs><clipPath id="cRib"><path d="M46 78C40 44 78 22 128 20c48-2 104 4 128 32 20 24 8 60-24 76-36 18-100 22-140 10-30-10-42-34-46-60z" transform="translate(152 84) scale(.87) translate(-152 -84)"/></clipPath></defs>
            <path d="M46 78C40 44 78 22 128 20c48-2 104 4 128 32 20 24 8 60-24 76-36 18-100 22-140 10-30-10-42-34-46-60z" transform="translate(0 15)" fill="#8E1F18" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <path d="M46 78C40 44 78 22 128 20c48-2 104 4 128 32 20 24 8 60-24 76-36 18-100 22-140 10-30-10-42-34-46-60z" fill="#F7E3C2" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <g clip-path="url(#cRib)">
              <rect width="300" height="170" fill="#C4362B"/>
              <path d="M40 96C70 58 120 50 160 58c40 8 74 20 110 6v-60H40z" fill="#B02A22"/>
              <path d="M56 100C84 60 124 54 160 60c40 8 70 20 104 8" fill="none" stroke="#F7E3C2" stroke-width="7" stroke-linecap="round"/>
              <ellipse cx="160" cy="100" rx="62" ry="30" fill="#D4493B"/>
              <path d="M70 108c10-12 26-12 34 0 6 10-6 18-18 16-10-2-20-8-16-16z" fill="#F7E3C2"/>
              <g fill="none" stroke="#F7E3C2" stroke-width="3.5" stroke-linecap="round"><path d="M120 92c8 6 16 6 22 0"/><path d="M150 112c10 4 18 2 24-4"/><path d="M178 88c6 8 14 10 22 6"/><path d="M196 110c8 2 14-2 18-8"/><path d="M132 106l10 8"/><path d="M162 84l8 6"/><path d="M110 118c8 6 18 6 26 2"/><path d="M96 44c12-6 26-8 40-6"/><path d="M160 40c14 0 28 4 40 10"/><path d="M214 56c8 4 14 10 18 18"/></g>
            </g>
            <g class="cartel"><path d="M232 62V4" stroke="#4A120B" stroke-width="5" stroke-linecap="round"/><rect x="180.0" y="-26" width="104" height="34" rx="4" fill="#F6C445" stroke="#4A120B" stroke-width="5"/><text x="232" y="-1" text-anchor="middle" font-size="20" fill="#7B2218">Rib eye</text></g>
          </svg>
          <svg viewBox="0 0 300 170" data-corte="arrachera">
            <defs><clipPath id="cArr"><path d="M6 92c2-20 20-30 46-28 30 2 44-16 78-20 36-4 62 10 96 4 28-6 60 2 68 22 6 18-10 32-34 36-30 6-50-4-82 4-34 8-58 26-98 22-40-4-76-16-74-40z"/></clipPath></defs>
            <path d="M6 92c2-20 20-30 46-28 30 2 44-16 78-20 36-4 62 10 96 4 28-6 60 2 68 22 6 18-10 32-34 36-30 6-50-4-82 4-34 8-58 26-98 22-40-4-76-16-74-40z" transform="translate(0 8)" fill="#6E1712" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <path d="M6 92c2-20 20-30 46-28 30 2 44-16 78-20 36-4 62 10 96 4 28-6 60 2 68 22 6 18-10 32-34 36-30 6-50-4-82 4-34 8-58 26-98 22-40-4-76-16-74-40z" fill="#A3261E" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <g clip-path="url(#cArr)" fill="none" stroke-linecap="round">
              <g stroke="#CF4A3D" stroke-width="5"><path d="M24 60l22 80"/><path d="M42 54l24 84"/><path d="M62 50l24 88"/><path d="M82 46l24 86"/><path d="M102 40l24 86"/><path d="M122 36l24 84"/><path d="M142 34l24 82"/><path d="M162 36l22 78"/><path d="M182 40l22 76"/><path d="M202 40l22 76"/><path d="M222 38l22 76"/><path d="M242 40l20 70"/><path d="M262 46l16 58"/></g>
              <path d="M10 76c20-14 44-8 60-18 22-14 52-22 80-18" stroke="#F7E3C2" stroke-width="6"/>
              <path d="M236 52c20-6 40 0 52 14" stroke="#F7E3C2" stroke-width="5"/>
            </g>
            <path d="M262 62c16-14 34-8 32 10-2 14-16 22-30 20" fill="#8A1D17" stroke="#4A120B" stroke-width="6" stroke-linejoin="round"/>
            <g class="cartel"><path d="M84 72V14" stroke="#4A120B" stroke-width="5" stroke-linecap="round"/><rect x="19.0" y="-16" width="130" height="34" rx="4" fill="#F6C445" stroke="#4A120B" stroke-width="5"/><text x="84" y="9" text-anchor="middle" font-size="20" fill="#7B2218">Arrachera</text></g>
          </svg>
          <svg viewBox="0 0 300 170" data-corte="picana">
            <defs><clipPath id="cPic"><path d="M58 92c-4-26 36-58 90-66 46-6 98 10 106 40 6 26-40 50-94 56-50 6-98-4-102-30z"/></clipPath></defs>
            <path d="M58 92c-4-26 36-58 90-66 46-6 98 10 106 40 6 26-40 50-94 56-50 6-98-4-102-30z" transform="translate(0 30)" fill="#B52E25" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <path d="M58 92v30M254 68v28" stroke="#4A120B" stroke-width="7"/>
            <path d="M58 92c-4-26 36-58 90-66 46-6 98 10 106 40 6 26-40 50-94 56-50 6-98-4-102-30z" transform="translate(0 9)" fill="#F7E3C2" stroke="#4A120B" stroke-width="5" stroke-linejoin="round"/>
            <path d="M76 142c40 12 110 6 160-22" fill="none" stroke="#D4493B" stroke-width="5" stroke-linecap="round"/>
            <path d="M58 92c-4-26 36-58 90-66 46-6 98 10 106 40 6 26-40 50-94 56-50 6-98-4-102-30z" fill="#FBEED6" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <g clip-path="url(#cPic)" fill="none" stroke="#E0BE86" stroke-width="4"><path d="M40 60l90 80M70 34l110 100M104 14l120 108M140 4l120 104M180 0l100 90M260 20l-150 130M232 6l-170 140M196 0L40 128M150 6L40 96"/></g>
            <g class="cartel"><path d="M214 58V0" stroke="#4A120B" stroke-width="5" stroke-linecap="round"/><rect x="166.0" y="-30" width="96" height="34" rx="4" fill="#F6C445" stroke="#4A120B" stroke-width="5"/><text x="214" y="-5" text-anchor="middle" font-size="20" fill="#7B2218">Picaña</text></g>
          </svg>
          <svg viewBox="0 0 300 170" data-corte="tomahawk">
            <defs><clipPath id="cTom"><path d="M20 96c-4-30 22-56 62-60 40-4 86 10 96 40 8 26-14 52-52 60-44 8-100-8-106-40z" transform="translate(100 92) scale(.86) translate(-100 -92)"/></clipPath></defs>
            <path d="M160 86L286 18c12-6 24 8 14 18 12 2 12 20-2 20L176 116z" transform="translate(0 12)" fill="#C9A66B" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <path d="M160 86L286 18c12-6 24 8 14 18 12 2 12 20-2 20L176 116z" fill="#FBEED6" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <path d="M20 96c-4-30 22-56 62-60 40-4 86 10 96 40 8 26-14 52-52 60-44 8-100-8-106-40z" transform="translate(0 15)" fill="#8E1F18" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <path d="M20 96c-4-30 22-56 62-60 40-4 86 10 96 40 8 26-14 52-52 60-44 8-100-8-106-40z" fill="#F7E3C2" stroke="#4A120B" stroke-width="7" stroke-linejoin="round"/>
            <g clip-path="url(#cTom)">
              <rect width="300" height="170" fill="#C4362B"/>
              <path d="M30 104c20-34 54-40 84-34 24 6 44 10 66 2" fill="none" stroke="#F7E3C2" stroke-width="6" stroke-linecap="round"/>
              <ellipse cx="104" cy="106" rx="46" ry="24" fill="#D4493B"/>
              <g fill="none" stroke="#F7E3C2" stroke-width="3.5" stroke-linecap="round"><path d="M76 100c8 6 16 6 22 0"/><path d="M104 116c8 4 16 2 22-4"/><path d="M122 96c6 6 12 8 18 4"/><path d="M62 60c10-6 22-8 34-6"/><path d="M112 56c12 0 22 4 32 10"/></g>
              <circle cx="50" cy="104" r="8" fill="#F7E3C2"/>
            </g>
            <g class="cartel"><path d="M74 58V0" stroke="#4A120B" stroke-width="5" stroke-linecap="round"/><rect x="10.0" y="-30" width="128" height="34" rx="4" fill="#F6C445" stroke="#4A120B" stroke-width="5"/><text x="74" y="-5" text-anchor="middle" font-size="20" fill="#7B2218">Tomahawk</text></g>
          </svg>`;
