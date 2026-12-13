import { Component } from 'react'

class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
    this.handleReset = this.handleReset.bind(this)
    this.handleReload = this.handleReload.bind(this)
    this.handleGoHome = this.handleGoHome.bind(this)
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, errorInfo) {
    console.error('Nieoczekiwany błąd interfejsu:', error, errorInfo)
  }

  handleReset() {
    this.setState({ error: null })
  }

  handleReload() {
    window.location.reload()
  }

  handleGoHome() {
    window.location.hash = '#/'
    window.location.reload()
  }

  render() {
    const { error } = this.state
    if (!error) {
      return this.props.children
    }

    const errorMessage = error?.message ? String(error.message) : 'Nieznany błąd'
    const errorStack = import.meta.env.DEV && error?.stack ? String(error.stack) : ''

    return (
      <div className="main error-boundary" role="alert">
        <h1>Coś poszło nie tak</h1>
        <p className="error-boundary-message">
          Wystąpił nieoczekiwany błąd aplikacji. Możesz spróbować ponownie, wrócić do ekranu
          startowego albo odświeżyć stronę.
        </p>
        <div className="error-boundary-actions">
          <button type="button" onClick={this.handleReset}>Spróbuj ponownie</button>
          <button type="button" onClick={this.handleGoHome}>Wróć do ekranu startowego</button>
          <button type="button" onClick={this.handleReload}>Odśwież stronę</button>
        </div>
        {import.meta.env.DEV ? (
          <details className="error-boundary-details">
            <summary>Szczegóły błędu (widoczne tylko w trybie deweloperskim)</summary>
            <pre>{errorStack || errorMessage}</pre>
          </details>
        ) : null}
      </div>
    )
  }
}

export default ErrorBoundary
