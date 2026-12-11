import React from 'react'
import ReactDOM from 'react-dom'
import './theme.css'
import './assistant.css'
import App from './App.tsx'

const container = document.getElementById('root')!

ReactDOM.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
  container
)
