import React from "react";
import ReactDOM from "react-dom/client";
import App from "@/App.jsx";
import "@/index.css";
import { restoreAfterLogin } from "@/lib/auth";

restoreAfterLogin();

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
