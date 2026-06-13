import type { Config } from "tailwindcss";

const config: Config = {
  // Only apply `hover:` styles on devices that actually support hovering.
  // On touchscreens this prevents the classic "first tap just triggers hover,
  // second tap activates" double-tap problem.
  future: {
    hoverOnlyWhenSupported: true,
  },
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: "#0a0a0f",
        panel: "#14141c",
        panel2: "#1c1c28",
        muted: "#8b8ba7",
        // Reaction palette
        mindblown: "#a855f7",
        agree: "#22c55e",
        fire: "#f97316",
        confused: "#eab308",
        lost: "#ef4444",
        question: "#38bdf8",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "sans-serif"],
      },
      keyframes: {
        pop: {
          "0%": { transform: "scale(1)" },
          "40%": { transform: "scale(1.18)" },
          "100%": { transform: "scale(1)" },
        },
        floatUp: {
          "0%": { transform: "translateY(0) scale(1)", opacity: "1" },
          "100%": { transform: "translateY(-80px) scale(1.6)", opacity: "0" },
        },
        valuePop: {
          "0%": { transform: "scale(1.14)", opacity: "0.55" },
          "100%": { transform: "scale(1)", opacity: "1" },
        },
      },
      animation: {
        pop: "pop 0.3s ease-out",
        floatUp: "floatUp 0.9s ease-out forwards",
        valuePop: "valuePop 0.4s ease-out",
      },
    },
  },
  plugins: [],
};

export default config;
